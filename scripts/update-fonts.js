#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Vendors the fonts that Dez ships: downloads each font file of FONT_SOURCES
// and the license of its source, checks the fonts, and writes the files and
// their manifest into src-tauri/fonts/. The font files are in Git LFS
// (.gitattributes); the licenses and the manifest are plain Git.
//
// Why Dez ships fonts: the bundled ffmpeg has no fontconfig and no CoreText,
// so its text filters (drawtext, subtitles, ass) find no font of the
// computer, and ffmpeg may open only the files of its work folder. A call
// names the shipped fonts that it needs, and Dez copies them there.
//
// src-tauri/build.rs checks the files against the manifest in every build,
// and `bundle.resources` (tauri.conf.json) ships the folder.

const USAGE = `Vendor the fonts that Dez ships (FONT_SOURCES of this script).

Usage:
  node scripts/update-fonts.js

The script takes no argument. It downloads each font and license from its
pinned URL, checks the fonts, and writes them and manifest.json into
src-tauri/fonts/.`;

// The commit of notofonts/notofonts.github.io that the Noto fonts come from.
// The family repositories of Noto keep no font files in Git, and give each
// release as one zip of every build form (117 MB for Noto Sans). The files
// of this commit are the same bytes as the files of the release zips that
// FONT_SOURCES names, and `fontFacts` checks that each font has the
// version of its release.
const NOTO_FONTS_COMMIT = 'ebbf5a34c2aaac39770e02d24afcfe9a8ad55e3e';

// The URL of a file of a GitHub repository at a commit.
function githubFile(repository, commit, path) {
  return `https://raw.githubusercontent.com/${repository}/${commit}/${path}`;
}

// The unhinted build of a Noto family: hints help only small text on a
// screen, and the hinted files are larger.
function notoFonts(family, styles) {
  return styles.map(style => {
    const file = `${family}-${style}.ttf`;
    return { file, url: githubFile('notofonts/notofonts.github.io', NOTO_FONTS_COMMIT, `fonts/${family}/unhinted/ttf/${file}`) };
  });
}

// A source whose fonts are files of its own repository, at the commit of its
// release (or of its label, for a repository with no tags).
function releaseFonts(source, folder, files) {
  const fonts = files.map(file => ({ file, url: githubFile(source.repository, source.commit, `${folder}/${file}`) }));
  return { ...source, fonts };
}

// The URL of the license file of a source.
function licenseUrl(source) {
  return githubFile(source.repository, source.commit, source.licensePath);
}

// The fonts that Dez ships, by source: the repository and release tag of the
// fonts (or, for a repository with no tags, a label that ends with the
// version of its fonts), the commit of that tag, the scripts that they
// cover, the license (its SPDX id, for the manifest and Help › Thank You),
// the license file of the release (the path in the repository, and the name
// in src-tauri/fonts/), and the font files.
//
// `display: true` marks a poster font. A run gets it in `dez.fonts`, and
// the video tool takes it, but `useShippedFonts` (dez-media/canvas) and
// `renderScene` (dez-media/scene) leave it out of their fallback fonts: a
// text draws with it only when it names it first.
//
// The order of the list is the order of the manifest, of `dez.fonts`, and
// of each fallback list: a run takes a character from the first family that
// has it, so the math and symbol fonts come before the fonts of other
// scripts, whose own symbol glyphs do not match Noto Sans.
//
// Each URL is at a commit, never at a tag: a tag can move, and the script
// takes the bytes that it gets and writes their SHA-256 into the manifest.
// The commit of a tag: `git ls-remote https://github.com/<repository>
// 'refs/tags/<release>*'` (an annotated tag gives its commit on the `^{}`
// line).
//
// One static font per file: the drawtext filter draws with the first face of
// its file, so a collection (.ttc) would give one of its fonts, and a
// variable font only its default style. The Japanese CJK fonts hold the
// whole Pan-CJK glyph set, with the Japanese glyph forms. All the files are
// about 63 MB, of which the CJK files are 58 MB.
export const FONT_SOURCES = [
  {
    repository: 'notofonts/latin-greek-cyrillic',
    release: 'NotoSans-v2.015',
    commit: 'c4a321e123e4d4ff315f57f4e0adf294fe3a95be',
    scripts: 'Latin, Greek, Cyrillic',
    license: 'OFL-1.1',
    licensePath: 'OFL.txt',
    licenseFile: 'NotoSans-OFL.txt',
    fonts: notoFonts('NotoSans', ['Regular', 'Bold', 'Light', 'ExtraCondensedBold', 'ExtraCondensedBlack'])
  },
  {
    repository: 'notofonts/math',
    release: 'NotoSansMath-v3.000',
    commit: '00e9941d95b2a355399a66f3990ffde6e4985676',
    scripts: 'math symbols and letters',
    license: 'OFL-1.1',
    licensePath: 'OFL.txt',
    licenseFile: 'NotoSansMath-OFL.txt',
    fonts: notoFonts('NotoSansMath', ['Regular'])
  },
  {
    repository: 'notofonts/symbols',
    release: 'NotoSansSymbols2-v2.008',
    commit: '25b00f0d3f40873a005287514ba2a48558655314',
    scripts: 'symbols (arrows, check marks, shapes)',
    license: 'OFL-1.1',
    licensePath: 'OFL.txt',
    licenseFile: 'NotoSansSymbols2-OFL.txt',
    fonts: notoFonts('NotoSansSymbols2', ['Regular'])
  },
  {
    repository: 'notofonts/arabic',
    release: 'NotoSansArabic-v2.013',
    commit: '1b2b7e5c6ce3ab4d50681c854892325530084c35',
    scripts: 'Arabic',
    license: 'OFL-1.1',
    licensePath: 'OFL.txt',
    licenseFile: 'NotoSansArabic-OFL.txt',
    fonts: notoFonts('NotoSansArabic', ['Regular', 'Bold'])
  },
  {
    repository: 'notofonts/hebrew',
    release: 'NotoSansHebrew-v3.001',
    commit: '036f3206f67caac235cf8546a7751d3440771a7e',
    scripts: 'Hebrew',
    license: 'OFL-1.1',
    licensePath: 'OFL.txt',
    licenseFile: 'NotoSansHebrew-OFL.txt',
    fonts: notoFonts('NotoSansHebrew', ['Regular', 'Bold'])
  },
  {
    repository: 'notofonts/devanagari',
    release: 'NotoSansDevanagari-v2.007',
    commit: 'e123d230c160ebe949d731cc19017cdb354180d1',
    scripts: 'Devanagari',
    license: 'OFL-1.1',
    licensePath: 'OFL.txt',
    licenseFile: 'NotoSansDevanagari-OFL.txt',
    fonts: notoFonts('NotoSansDevanagari', ['Regular', 'Bold'])
  },
  releaseFonts(
    {
      repository: 'notofonts/noto-cjk',
      release: 'Sans2.004',
      commit: '523d033d6cb47f4a80c58a35753646f5c3608a78',
      scripts: 'Chinese, Japanese, Korean (Japanese glyph forms)',
      license: 'OFL-1.1',
      licensePath: 'LICENSE',
      licenseFile: 'NotoSansCJKjp-OFL.txt'
    },
    'Sans/OTF/Japanese',
    ['NotoSansCJKjp-Regular.otf', 'NotoSansCJKjp-Bold.otf']
  ),
  releaseFonts(
    {
      repository: 'notofonts/noto-cjk',
      release: 'Serif2.003',
      commit: '9b0f1436e455d902de067a2501422e5dc71ad16b',
      scripts: 'Chinese, Japanese, Korean (Japanese glyph forms)',
      license: 'OFL-1.1',
      // The Serif releases have no LICENSE at the root.
      licensePath: 'Serif/LICENSE',
      licenseFile: 'NotoSerifCJKjp-OFL.txt'
    },
    'Serif/OTF/Japanese',
    ['NotoSerifCJKjp-Black.otf']
  ),
  releaseFonts(
    {
      repository: 'JetBrains/JetBrainsMono',
      release: 'v2.304',
      commit: 'cd5227bd1f61dff3bbd6c814ceaf7ffd95e947d9',
      scripts: 'Latin, Greek, Cyrillic (monospaced)',
      license: 'OFL-1.1',
      licensePath: 'OFL.txt',
      licenseFile: 'JetBrainsMono-OFL.txt'
    },
    'fonts/ttf',
    ['JetBrainsMono-Regular.ttf', 'JetBrainsMono-Bold.ttf']
  ),
  // Anton and Bebas Neue have no release tags: their labels name the
  // version of the font (name ID 5), which `fontFacts` checks.
  releaseFonts(
    {
      repository: 'googlefonts/AntonFont',
      release: 'Anton-v2.116',
      commit: 'beb92fcad87808357123bb66881b4032dc96efe7',
      scripts: 'Latin (a tall, heavy poster face)',
      license: 'OFL-1.1',
      licensePath: 'OFL.txt',
      licenseFile: 'Anton-OFL.txt',
      display: true
    },
    'fonts',
    ['Anton-Regular.ttf']
  ),
  releaseFonts(
    {
      repository: 'dharmatype/Bebas-Neue',
      release: 'BebasNeue-v2.000',
      commit: '686d14af640c17af3691c597778f121d840d9051',
      scripts: 'Latin (tall poster capitals only)',
      license: 'OFL-1.1',
      licensePath: 'OFL.txt',
      licenseFile: 'BebasNeue-OFL.txt',
      display: true
    },
    'fonts/BebasNeue(2018)ByDhamraType/ttf',
    ['BebasNeue-Regular.ttf']
  ),
  // The CFF (OTF) files of Montserrat: its TTF files are hinted and larger,
  // and hints help only small text on a screen. Each reader of the fonts
  // (FreeType in drawtext, libass, skia-canvas, and opentype.js in Wanim)
  // reads CFF outlines, as for the CJK fonts.
  releaseFonts(
    {
      repository: 'JulietaUla/Montserrat',
      release: 'v9.000',
      commit: 'f1f4e9b630b6ac52f1c55c572b29d2a5c3535139',
      scripts: 'Latin, Cyrillic (a wide, heavy geometric title face)',
      license: 'OFL-1.1',
      licensePath: 'OFL.txt',
      licenseFile: 'Montserrat-OFL.txt',
      display: true
    },
    'fonts/otf',
    ['Montserrat-ExtraBold.otf', 'Montserrat-Black.otf']
  )
];

// The sfnt version of a TrueType or OpenType font: TrueType outlines (two
// forms), or CFF outlines (`OTTO`).
const FONT_SIGNATURES = ['00010000', '74727565', '4f54544f'];

// The table records of an sfnt font: tag → { offset, length }.
function fontTables(bytes) {
  const count = bytes.readUInt16BE(4);
  const tables = new Map();
  for (let index = 0; index < count; index++) {
    const record = 12 + index * 16;
    tables.set(bytes.toString('latin1', record, record + 4), {
      offset: bytes.readUInt32BE(record + 8),
      length: bytes.readUInt32BE(record + 12)
    });
  }
  return tables;
}

// The English (US) Windows names of a font: its family (name ID 1), style
// (name ID 2), and version (name ID 5). libass matches a font by these
// family names and by the full names; a font that has a typographic family
// (name ID 16, "Noto Serif CJK JP" of NotoSerifCJKjp-Black) still has its
// own family in ID 1 ("Noto Serif CJK JP Black"). Throws when one is missing.
export function fontNames(bytes) {
  const table = fontTables(bytes).get('name');
  if (!table) throw new Error('has no name table');
  const count = bytes.readUInt16BE(table.offset + 2);
  const strings = table.offset + bytes.readUInt16BE(table.offset + 4);
  const names = new Map();
  for (let index = 0; index < count; index++) {
    const record = table.offset + 6 + index * 12;
    const [platform, encoding, language, id, length, offset] = [0, 2, 4, 6, 8, 10].map(at =>
      bytes.readUInt16BE(record + at)
    );
    // Windows, Unicode BMP, English (US): UTF-16BE text.
    if (platform === 3 && encoding === 1 && language === 0x409) {
      const text = Buffer.from(bytes.subarray(strings + offset, strings + offset + length));
      names.set(id, text.swap16().toString('utf16le'));
    }
  }
  const [family, style, version] = [1, 2, 5].map(id => names.get(id));
  if (!family || !style || !version) throw new Error('has no English Windows family, style, or version name');
  return { family, style, version };
}

// The weight of a font: `usWeightClass` of its OS/2 table (100 thin to 900
// black), which CSS, skia-canvas, and libass take. The style names cannot
// tell it: Noto Sans Light and Noto Serif CJK JP Black have the style
// "Regular". Throws when the table is missing.
export function fontWeight(bytes) {
  const table = fontTables(bytes).get('OS/2');
  if (!table) throw new Error('has no OS/2 table, which tells its weight');
  return bytes.readUInt16BE(table.offset + 4);
}

// The facts of a downloaded font that Dez may ship as a font of `release`
// (its family, style, and weight), or `{ problem }` when it is no such font.
export function fontFacts(bytes, release) {
  if (bytes.length < 12) return { problem: 'is not a font' };
  const signature = bytes.toString('hex', 0, 4);
  if (signature === '74746366') return { problem: 'is a font collection (ttcf); Dez ships one font per file' };
  if (!FONT_SIGNATURES.includes(signature)) return { problem: 'is not a TrueType or OpenType font' };
  if (fontTables(bytes).has('fvar')) return { problem: 'is a variable font (fvar); Dez ships static fonts' };
  let names, weight;
  try {
    names = fontNames(bytes);
    weight = fontWeight(bytes);
  } catch (error) {
    return { problem: error.message };
  }
  // The release tags end with the version (NotoSans-v2.015, Sans2.004,
  // v2.304), and the fonts name it as "Version 2.015" (with more text after
  // a `;` in some).
  const releaseVersion = /(\d+\.\d+)$/.exec(release)?.[1];
  const fontVersion = /^Version (\d+\.\d+)\b/.exec(names.version)?.[1];
  if (!releaseVersion || fontVersion !== releaseVersion) {
    return { problem: `has the version "${names.version}", not the version of the release ${release}` };
  }
  return { family: names.family, style: names.style, weight };
}

// The text of src-tauri/fonts/manifest.json: what build.rs checks the fonts
// against, what the frontend tells of each font (its names, weight, scripts,
// and display mark), and where each font and its license come from. `fonts`
// are the facts of the downloaded files: for each font of FONT_SOURCES its
// source, file, names, weight, size, and SHA-256.
export function manifestText(fonts) {
  const manifest = {
    fonts: Object.fromEntries(
      fonts.map(({ source, file, url, family, style, weight, size, sha256 }) => [
        file,
        {
          family,
          style,
          weight,
          ...(source.display && { display: true }),
          scripts: source.scripts,
          repository: `https://github.com/${source.repository}`,
          release: source.release,
          url,
          license: source.license,
          licenseFile: source.licenseFile,
          licenseUrl: licenseUrl(source),
          size,
          sha256
        }
      ])
    )
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

// The bytes of a URL.
async function download(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`The server answered ${response.status} for ${url}.`);
  }
  return Buffer.from(await response.arrayBuffer());
}

// The file names that a manifest text names: the fonts and their licenses.
function manifestFiles(text) {
  const fonts = Object.entries(JSON.parse(text).fonts ?? {});
  return new Set(fonts.flatMap(([file, font]) => [file, font.licenseFile]));
}

async function main(args) {
  if (args.length > 0) {
    console.log(USAGE);
    process.exitCode = ['-h', '--help'].includes(args[0]) ? 0 : 1;
    return;
  }

  const fontsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'fonts');
  const manifestPath = join(fontsDir, 'manifest.json');
  mkdirSync(fontsDir, { recursive: true });
  // The downloads go into a folder next to the final files (the same file
  // system, so a rename moves them), and the final files change only after
  // every check passed: a failed run leaves the vendored fonts whole. The
  // folder is not in fonts/: `bundle.resources` ships all of fonts/, dot
  // folders too, and a killed run (no `finally`) leaves the folder.
  const downloadDir = mkdtempSync(join(fontsDir, '..', '.fonts-update-'));
  try {
    const fonts = [];
    for (const source of FONT_SOURCES) {
      const license = await download(licenseUrl(source));
      writeFileSync(join(downloadDir, source.licenseFile), license);

      for (const { file, url } of source.fonts) {
        console.log(`Downloading ${file}`);
        const bytes = await download(url);
        const { problem, family, style, weight } = fontFacts(bytes, source.release);
        if (problem) throw new Error(`${url} ${problem}.`);
        writeFileSync(join(downloadDir, file), bytes);
        const sha256 = createHash('sha256').update(bytes).digest('hex');
        fonts.push({ source, file, url, family, style, weight, size: bytes.length, sha256 });
      }
    }

    const manifest = manifestText(fonts);
    const kept = manifestFiles(manifest);
    // The files of the old list that the new one drops: the folder is
    // shipped as a whole (`bundle.resources`).
    const dropped = existsSync(manifestPath)
      ? [...manifestFiles(readFileSync(manifestPath, 'utf8'))].filter(file => !kept.has(file))
      : [];
    for (const file of kept) {
      renameSync(join(downloadDir, file), join(fontsDir, file));
    }
    for (const file of dropped) {
      rmSync(join(fontsDir, file), { force: true });
    }
    writeFileSync(manifestPath, manifest);

    console.log(`Vendored ${fonts.length} fonts in src-tauri/fonts/.
Next: build and test Dez, then commit the folder. "git lfs ls-files" must list the fonts.`);
  } catch (error) {
    console.error(`update-fonts: ${error.message}`);
    process.exitCode = 1;
  } finally {
    rmSync(downloadDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  await main(process.argv.slice(2));
}
