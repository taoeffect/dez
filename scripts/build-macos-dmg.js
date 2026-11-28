import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Makes the macOS DMG from the Dez.app that `tauri build --bundles app`
// wrote, with dmgbuild and the files of src-tauri/dmg/.
//
// Why: Apple has not notarized Dez, so macOS blocks the app of a downloaded
// DMG ("Not Opened", with no Open button). macOS 27 has one way past this
// with no Terminal and no administrator password: when the user opens a
// script document from a disk image, macOS asks "File Not Opened" with the
// checkbox "Don't warn me when opening applications on this disk image" and
// an Open Anyway button. After that, a Dez that the user drags out of the
// image opens with no warning. So the DMG holds "Allow Dez" (a compiled
// script with only comments), and its window background shows the steps.
// README.txt in the DMG tells the other ways.
//
// Tauri's DMG cannot hold extra files, and its window layout comes from a
// Finder script that it skips when CI is set. dmgbuild writes the layout
// (.DS_Store) itself. dmgbuild is Python: it runs in its own venv with the
// hash-pinned wheels of scripts/dmgbuild-requirements.txt.
//
// https://github.com/dmgbuild/dmgbuild
// https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unknown-developer-mh40616/mac

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tauriDir = join(root, 'src-tauri');
const dmgFiles = join(tauriDir, 'dmg');
const bundleDir = join(tauriDir, 'target', 'aarch64-apple-darwin', 'release', 'bundle');
const requirementsFile = join(root, 'scripts', 'dmgbuild-requirements.txt');
const venvDir = join(root, 'node_modules', '.cache', 'dez-dmgbuild');
const venvStamp = join(venvDir, 'dez-stamp.txt');
// The oldest Python that the pinned dmgbuild, ds-store, and mac-alias take.
const minimumPython = [3, 11];

function fail(message) {
  console.error(`build-macos-dmg: ${message}`);
  process.exit(1);
}

function run(command, args, options = {}) {
  return spawnSync(command, args, { encoding: 'utf8', ...options });
}

function runOrFail(what, command, args) {
  const result = run(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.error || result.status !== 0) {
    fail(`${what} failed.\n${result.error?.message || ''}${result.stdout || ''}${result.stderr || ''}`);
  }
  return result;
}

// Gives what is wrong with the signature of `app`, or null.
//
// A `tauri build` with no signing identity leaves the ad-hoc signature that
// the linker puts on the binary: it names the binary, not the bundle, and it
// seals no resources. macOS then calls the downloaded app "damaged", with no
// way to open it. `bundle.macOS.signingIdentity` "-" in tauri.conf.json makes
// Tauri sign the whole bundle ad hoc, with the hardened runtime and
// Entitlements.plist.
function signatureProblem(app, identifier) {
  const verify = run('codesign', ['--verify', '--deep', '--strict', app]);
  if (verify.error || verify.status !== 0) {
    return `codesign --verify --deep --strict refuses it.\n${verify.error?.message || verify.stderr}`;
  }
  // codesign -d writes its facts to stderr.
  const facts = run('codesign', ['-dv', '--verbose=4', app]).stderr || '';
  const lines = facts.split('\n');
  const problems = [];
  if (!lines.includes(`Identifier=${identifier}`)) problems.push(`its identifier is not ${identifier}`);
  if (!lines.some((line) => line.startsWith('Sealed Resources '))) problems.push('it seals no resources');
  if (!lines.some((line) => line.startsWith('Info.plist entries='))) problems.push('its Info.plist is not bound');
  if (problems.length === 0) return null;
  return `it has only the linker's signature (${problems.join(', ')}), and macOS would call it damaged. Build it with bundle.macOS.signingIdentity "-" in src-tauri/tauri.conf.json (npm run build:macos:dmg does).\n${facts}`;
}

// dmgbuild copies the app into the image, and a Finder flag that it sets on
// the bundle is an xattr that `--strict` refuses. So the app in the DMG gets
// the same check as the app that Tauri built.
//
// macOS 27 deprecates hdiutil for `diskutil image`. The build needs Xcode 26,
// so the Mac is macOS 15.6 or newer, which has `diskutil image`. Before macOS
// 27.2, `diskutil image attach` waits on a GUI prompt for an image with a
// license agreement; this DMG has none. An eject of the mount point ejects
// the whole image, but leaves the empty folder.
function appInDmgProblem(dmg, appName, identifier) {
  const mountPoint = mkdtempSync(join(tmpdir(), 'dez-dmg-check-'));
  const attach = run('diskutil', ['image', 'attach', '--readOnly', '--nobrowse', '--mountPoint', mountPoint, dmg]);
  if (attach.error || attach.status !== 0) {
    rmdirSync(mountPoint);
    return `diskutil image attach could not attach it.\n${attach.error?.message || attach.stderr}`;
  }
  const problem = signatureProblem(join(mountPoint, appName), identifier);
  const eject = run('diskutil', ['eject', mountPoint]);
  if (eject.error || eject.status !== 0) {
    console.error(`build-macos-dmg: diskutil could not eject ${mountPoint}; eject it by hand.\n${eject.error?.message || eject.stderr}`);
  } else {
    rmdirSync(mountPoint);
  }
  return problem;
}

// Gives the dmgbuild program of the venv, and makes the venv when it is
// missing or when the requirements or the Python changed since it was made.
function dmgbuildProgram() {
  // One JSON line: sys.version can hold a newline (the python3 of macOS puts
  // its compiler on a second line).
  const probe = run('python3', ['-c', 'import json, sys; print(json.dumps([sys.version_info[0], sys.version_info[1], sys.version, sys.executable]))']);
  if (probe.error || probe.status !== 0) {
    fail(`could not run python3. dmgbuild needs Python ${minimumPython.join('.')} or newer.\n${probe.error?.message || probe.stderr || ''}`);
  }
  const [major, minor, version, executable] = JSON.parse(probe.stdout);
  if (major < minimumPython[0] || (major === minimumPython[0] && minor < minimumPython[1])) {
    fail(`dmgbuild needs Python ${minimumPython.join('.')} or newer, and python3 (${executable}) is ${major}.${minor}. Install a newer Python (for example \`brew install python\`) and put it first in PATH.`);
  }

  const program = join(venvDir, 'bin', 'dmgbuild');
  const stamp = `${readFileSync(requirementsFile, 'utf8')}\n${version}\n${executable}\n`;
  if (existsSync(program) && existsSync(venvStamp) && readFileSync(venvStamp, 'utf8') === stamp) {
    return program;
  }

  rmSync(venvDir, { recursive: true, force: true });
  mkdirSync(dirname(venvDir), { recursive: true });
  runOrFail('python3 -m venv', 'python3', ['-m', 'venv', venvDir]);
  runOrFail('the install of dmgbuild', join(venvDir, 'bin', 'python'), [
    '-m', 'pip', 'install',
    '--quiet', '--disable-pip-version-check', '--no-input',
    '--only-binary', ':all:', '--require-hashes',
    '-r', requirementsFile
  ]);
  writeFileSync(venvStamp, stamp);
  return program;
}

// Draws background.svg into background.png and background@2x.png, which
// dmgbuild joins into one HiDPI TIFF. sips draws an SVG at the size of the
// width and height attributes of its <svg> element, so the 2x copy doubles
// both and keeps the viewBox.
function drawBackground(stage) {
  const svgFile = join(dmgFiles, 'background.svg');
  const svg = readFileSync(svgFile, 'utf8');
  const sizePattern = /(<svg\b[^>]*?\swidth=")(\d+)("\s+height=")(\d+)"/;
  if (!sizePattern.test(svg)) {
    fail(`${svgFile} needs width and height attributes, in that order, on its <svg> element.`);
  }
  const svg2x = svg.replace(sizePattern, (_, before, width, between, height) => `${before}${width * 2}${between}${height * 2}"`);
  const svg2xFile = join(stage, 'background@2x.svg');
  writeFileSync(svg2xFile, svg2x);

  runOrFail('sips (background.png)', 'sips', ['-s', 'format', 'png', svgFile, '--out', join(stage, 'background.png')]);
  runOrFail('sips (background@2x.png)', 'sips', ['-s', 'format', 'png', svg2xFile, '--out', join(stage, 'background@2x.png')]);
  rmSync(svg2xFile);
}

// AppKit from JXA: NSWorkspace writes the icon in every size, as a resource
// fork and a Finder flag. It sends no Apple event, so macOS asks for no
// permission.
const setIconScript = `
ObjC.import('AppKit');
function run(argv) {
  const image = $.NSImage.alloc.initWithContentsOfFile(argv[0]);
  if (image.isNil()) return 'no image';
  return $.NSWorkspace.sharedWorkspace.setIconForFileOptions(image, argv[1], 0) ? 'ok' : 'failed';
}`;

// Gives "Allow Dez" the key of allow-icon.svg as its icon, so that it does not
// look like a text file. dmgbuild copies the files with ditto, which keeps
// the icon.
function setAllowIcon(stage, file) {
  const png = join(stage, 'allow-icon.png');
  runOrFail('sips (allow-icon.png)', 'sips', ['-s', 'format', 'png', join(dmgFiles, 'allow-icon.svg'), '--out', png]);
  const result = runOrFail('osascript (the icon of Allow Dez)', 'osascript', ['-l', 'JavaScript', '-e', setIconScript, png, file]);
  if (result.stdout.trim() !== 'ok') {
    fail(`NSWorkspace could not set the icon of ${file}: ${result.stdout.trim()}`);
  }
}

if (process.platform !== 'darwin') {
  fail('the macOS DMG can only be made on macOS.');
}

const tauriConfig = JSON.parse(readFileSync(join(tauriDir, 'tauri.conf.json'), 'utf8'));
const productName = tauriConfig.productName;
const app = join(bundleDir, 'macos', `${productName}.app`);
const output = join(bundleDir, 'dmg', `${productName}_${tauriConfig.version}_aarch64.dmg`);

if (!existsSync(app)) {
  fail(`${app} is missing. Build it first: tauri build --target aarch64-apple-darwin --bundles app (npm run build:macos:dmg does both).`);
}

const builtAppProblem = signatureProblem(app, tauriConfig.identifier);
if (builtAppProblem) {
  fail(`${app}: ${builtAppProblem}`);
}
const dmgbuild = dmgbuildProgram();

const stage = mkdtempSync(join(tmpdir(), 'dez-dmg-'));
// fail() exits the process, so the stage folder goes in an exit handler.
process.on('exit', () => rmSync(stage, { recursive: true, force: true }));
// Node runs no 'exit' handler when a signal stops it. With a listener, Ctrl-C
// stops only the program that runs (dmgbuild, codesign), and the script then
// fails and cleans up.
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(signal, () => process.exit(code));
}

drawBackground(stage);
// A compiled script, not the .applescript text: a code editor can take
// .applescript files, and then macOS asks no question.
const allowFile = join(stage, 'Allow Dez.scpt');
runOrFail('osacompile', 'osacompile', ['-o', allowFile, join(dmgFiles, 'Allow Dez.applescript')]);
setAllowIcon(stage, allowFile);
copyFileSync(join(dmgFiles, 'README.txt'), join(stage, 'README.txt'));

mkdirSync(dirname(output), { recursive: true });
rmSync(output, { force: true });
const result = spawnSync(dmgbuild, [
  '-s', join(dmgFiles, 'settings.py'),
  '-D', `app=${app}`,
  '-D', `stage=${stage}`,
  '-D', `volume_icon=${join(tauriDir, 'icons', 'icon.icns')}`,
  productName,
  output
], { stdio: 'inherit' });

if (result.error || result.status !== 0 || !existsSync(output)) {
  fail(`dmgbuild did not make the DMG (its output is above).${result.error ? `\n${result.error.message}` : ''}`);
}

const dmgProblem = appInDmgProblem(output, `${productName}.app`, tauriConfig.identifier);
if (dmgProblem) {
  rmSync(output, { force: true });
  fail(`the ${productName}.app in the DMG: ${dmgProblem}`);
}

console.log(`build-macos-dmg: wrote ${output}`);
