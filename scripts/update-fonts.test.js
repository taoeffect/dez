import { describe, expect, it } from 'vitest';
import { FONT_SOURCES, fontFacts, fontNames, fontWeight, manifestText } from './update-fonts.js';

// A name record of a font: platform, encoding, language, name ID, text.
const english = (id, text) => [3, 1, 0x409, id, text];

// A small sfnt font: its signature, a name table of the given name records
// (Windows texts are UTF-16BE, Mac texts Latin-1), an OS/2 table with its
// weight (none when `weight` is null), and more tables with no content.
function font({
  signature = '00010000',
  names = [english(1, 'Noto Sans'), english(2, 'Regular'), english(5, 'Version 2.015')],
  weight = 400,
  tables = []
} = {}) {
  const texts = names.map(([platform, , , , text]) =>
    platform === 3 ? Buffer.from(text, 'utf16le').swap16() : Buffer.from(text, 'latin1')
  );
  const nameHeader = Buffer.alloc(6 + names.length * 12);
  nameHeader.writeUInt16BE(names.length, 2);
  nameHeader.writeUInt16BE(nameHeader.length, 4);
  let textOffset = 0;
  names.forEach(([platform, encoding, language, id], index) => {
    const record = 6 + index * 12;
    [platform, encoding, language, id, texts[index].length, textOffset].forEach((value, at) =>
      nameHeader.writeUInt16BE(value, record + at * 2)
    );
    textOffset += texts[index].length;
  });
  // usWeightClass is at offset 4 of the OS/2 table.
  const os2 = Buffer.alloc(8);
  if (weight !== null) os2.writeUInt16BE(weight, 4);
  const contents = [
    ['name', Buffer.concat([nameHeader, ...texts])],
    ...(weight === null ? [] : [['OS/2', os2]]),
    ...tables.map(tag => [tag, Buffer.alloc(4)])
  ];

  const header = Buffer.alloc(12 + contents.length * 16);
  header.write(signature, 0, 'hex');
  header.writeUInt16BE(contents.length, 4);
  let offset = header.length;
  contents.forEach(([tag, content], index) => {
    const record = 12 + index * 16;
    header.write(tag, record, 'latin1');
    header.writeUInt32BE(offset, record + 8);
    header.writeUInt32BE(content.length, record + 12);
    offset += content.length;
  });
  return Buffer.concat([header, ...contents.map(([, content]) => content)]);
}

describe('fontFacts', () => {
  const problem = (bytes, release = 'NotoSans-v2.015') => fontFacts(bytes, release).problem;

  it.each([
    ['Version 2.015', 'NotoSans-v2.015'],
    ['Version 2.004;hotconv 1.0.118;makeotfexe 2.5.65603', 'Sans2.004'],
    ['Version 2.304; ttfautohint (v1.8.4.7-5d5b)', 'v2.304']
  ])('gives the facts of a static font whose version "%s" is the version of %s', (version, release) => {
    const names = [english(1, 'Noto Sans Light'), english(2, 'Regular'), english(5, version)];
    const facts = { family: 'Noto Sans Light', style: 'Regular', weight: 300 };
    expect(fontFacts(font({ names, weight: 300 }), release)).toEqual(facts);
    expect(fontFacts(font({ names, weight: 300, signature: '4f54544f' }), release)).toEqual(facts);
  });

  it('refuses a collection, a variable font, and a file that is no font', () => {
    expect(problem(font({ signature: '74746366' }))).toMatch(/collection/);
    expect(problem(font({ tables: ['fvar'] }))).toMatch(/variable font/);
    const pointer = Buffer.from('version https://git-lfs.github.com/spec/v1\noid sha256:aa\nsize 431364\n');
    expect(problem(pointer)).toMatch(/not a TrueType or OpenType font/);
    expect(problem(Buffer.from('<html>'))).toMatch(/not a font/);
  });

  // The manifest gives the weight of each font to the runs that draw text.
  it('refuses a font with no OS/2 table', () => {
    expect(problem(font({ weight: null }))).toMatch(/no OS\/2 table/);
  });

  it('refuses a font of another release, or with no version name', () => {
    const names = version => [english(1, 'A'), english(2, 'Regular'), english(5, version)];
    expect(problem(font({ names: names('Version 2.014') }))).toMatch(
      /"Version 2.014", not the version of the release NotoSans-v2.015/
    );
    expect(problem(font({ names: names('Version 2.0150') }))).toMatch(/not the version/);
    expect(problem(font({ names: [english(1, 'A'), english(2, 'Regular')] }))).toMatch(
      /no English Windows family, style, or version/
    );
  });
});

describe('fontNames', () => {
  it('reads the English Windows names, not those of another platform or language', () => {
    const names = [
      [1, 0, 0, 1, 'Mac Family'],
      [3, 1, 0x411, 1, 'ノト'],
      english(1, 'Noto Serif CJK JP Black'),
      english(2, 'Regular'),
      english(5, 'Version 2.003'),
      english(16, 'Noto Serif CJK JP'),
      english(17, 'Black')
    ];
    expect(fontNames(font({ names }))).toEqual({
      family: 'Noto Serif CJK JP Black',
      style: 'Regular',
      version: 'Version 2.003'
    });
  });
});

describe('fontWeight', () => {
  // Noto Sans Light and Noto Serif CJK JP Black have the style "Regular".
  it.each([300, 900])('reads the weight %i of the OS/2 table, whatever the style name', weight => {
    expect(fontWeight(font({ weight }))).toBe(weight);
  });

  it('throws for a font with no OS/2 table', () => {
    expect(() => fontWeight(font({ weight: null }))).toThrow(/no OS\/2 table/);
  });
});

describe('manifestText', () => {
  it('names each font file with its names, weight, source, license, size, and SHA-256, and marks a poster font', () => {
    const source = release => FONT_SOURCES.find(known => known.release === release);
    const [notoSans, cjkSans, anton] = [source('NotoSans-v2.015'), source('Sans2.004'), source('Anton-v2.116')];
    const fonts = [
      { source: notoSans, ...notoSans.fonts[0], family: 'Noto Sans', style: 'Regular', weight: 400, size: 10, sha256: 'a'.repeat(64) },
      { source: cjkSans, ...cjkSans.fonts[1], family: 'Noto Sans CJK JP', style: 'Bold', weight: 700, size: 20, sha256: 'b'.repeat(64) },
      { source: anton, ...anton.fonts[0], family: 'Anton', style: 'Regular', weight: 400, size: 30, sha256: 'c'.repeat(64) }
    ];
    const manifest = JSON.parse(manifestText(fonts));
    expect(Object.keys(manifest.fonts)).toEqual(['NotoSans-Regular.ttf', 'NotoSansCJKjp-Bold.otf', 'Anton-Regular.ttf']);
    expect(manifest.fonts['NotoSansCJKjp-Bold.otf']).toEqual({
      family: 'Noto Sans CJK JP',
      style: 'Bold',
      weight: 700,
      scripts: 'Chinese, Japanese, Korean (Japanese glyph forms)',
      repository: 'https://github.com/notofonts/noto-cjk',
      release: 'Sans2.004',
      url: 'https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/Sans/OTF/Japanese/NotoSansCJKjp-Bold.otf',
      license: 'OFL-1.1',
      licenseFile: 'NotoSansCJKjp-OFL.txt',
      licenseUrl: 'https://raw.githubusercontent.com/notofonts/noto-cjk/523d033d6cb47f4a80c58a35753646f5c3608a78/LICENSE',
      size: 20,
      sha256: 'b'.repeat(64)
    });
    expect(manifest.fonts['NotoSans-Regular.ttf'].licenseUrl).toBe(
      'https://raw.githubusercontent.com/notofonts/latin-greek-cyrillic/c4a321e123e4d4ff315f57f4e0adf294fe3a95be/OFL.txt'
    );
    expect(manifest.fonts['Anton-Regular.ttf']).toMatchObject({ family: 'Anton', weight: 400, display: true });
  });
});

describe('FONT_SOURCES', () => {
  // A tag can move: the script would take its new bytes with no error.
  it('pins every font URL and license URL to a commit', () => {
    const fonts = FONT_SOURCES.flatMap(source =>
      source.fonts.map(font => ({ source, ...font, family: 'F', style: 'Regular', size: 1, sha256: 'a'.repeat(64) }))
    );
    const urls = Object.values(JSON.parse(manifestText(fonts)).fonts).flatMap(font => [font.url, font.licenseUrl]);
    // raw.githubusercontent.com/<owner>/<repository>/<ref>/<path>
    const unpinned = urls.filter(url => !/^[0-9a-f]{40}$/.test(url.split('/')[5]));
    expect(unpinned).toEqual([]);
  });

  // Git LFS (.gitattributes) and the build check take only these names.
  it('names each font file and each license file once, with a font ending', () => {
    const files = FONT_SOURCES.flatMap(source => source.fonts.map(({ file }) => file));
    const licenses = FONT_SOURCES.map(source => source.licenseFile);
    expect(new Set([...files, ...licenses]).size).toBe(files.length + licenses.length);
    for (const file of files) expect(file).toMatch(/^[A-Za-z0-9-]+\.(ttf|otf)$/);
    for (const file of licenses) expect(file).toMatch(/^[A-Za-z0-9-]+\.txt$/);
  });
});
