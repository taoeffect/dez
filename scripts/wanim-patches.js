// The fixes of Wanim 0.1.3 that Dez makes at vendoring: scripts/update-libs.js
// runs `wanimPatches` as the `generated` function of the `wanim` entry, so
// that the files that Dez ships, and that manifest.json pins, are the patched
// ones. Each edit has an anchor, a text that must be in the file once: a new
// version of Wanim that changed it stops the run, and the patches need a
// check by hand.
//
// The fixes (to send upstream):
// - Font faces (dez-faces.js): `configure_fonts` takes faces with a family
//   and a weight; `<b>` and the `weight` and `font` options of a `Text`
//   choose the face of a run.
// - `<sub>`, `<sup>`, `<big>`, and `<small>` draw at their size, and a sub
//   goes below the baseline and a sup above it (the sign was the other one).
// - `MathTex` sets its formula in display style (`align*`), as LaTeX does.
// - An SVG `<text>` node draws its characters with the font chain: MathJax
//   writes one for each character that its TeX fonts lack (`\text{é}`, `✔`,
//   `\mathbb{1}`), and Wanim dropped them.
// - A font parses each glyph when a text first draws it (opentype.js
//   `lowMemory`), so that a chain with CJK faces fits in the heap of a run.
import { readFileSync } from 'node:fs';

// Dez's module of the faces, which the patched files import.
export const FACES_MODULE = 'dist/mobject/text/pango/dez-faces.js';

// The code of the edits. String.raw keeps the backslashes of the code, and
// no edit has a backtick or a `${`.
const code = (strings, ...values) => String.raw(strings, ...values).replace(/^\n/, '');

// The doc text of `configure_fonts` (in its .js and its .d.ts file).
const CONFIGURE_FONTS_DOC = [
  ' * CORS-enabled, e.g. jsDelivr) and file paths in Node; the first font that has',
  ' * a glyph for a character wins, so pass e.g. `[latinFont, cjkFont]`.'
].join('\n');
const CONFIGURE_FONTS_DOC_PATCHED = code`
 * CORS-enabled, e.g. jsDelivr) and file paths in Node.  Dez patch: an entry is
 * a path or a face (FontFaceSpec).  A run of text tries the families that it
 * names (font_family) first, then each fallback family in the order of the
 * chain, and in a family the face with the nearest weight: the first face that
 * has a glyph for a character wins.`;

// The edits of each file: [anchor, the text that takes its place].
const PATCHES = {
  'dist/mobject/text/pango/markup-parser.js': [
    [
      '    b: { weight: "bold" },\n',
      code`
    // Dez patch: the weight key of a span (weight=), which the faces read.
    b: { font_weight: 700 },
`
    ],
    [
      '    sub: { baseline_shift: -0.5, scale: 0.7 },\n    sup: { baseline_shift: 0.5, scale: 0.7 },\n',
      code`
    // Dez patch: Pango's <sub> and <sup>: the size and the shift of a script,
    // which the font of the text before it gives (dez-faces.js).
    sub: { baseline_shift: "subscript", font_scale: "subscript" },
    sup: { baseline_shift: "superscript", font_scale: "superscript" },
`
    ],
    [
      '            case "scale":\n',
      code`
            // Dez patch: Pango's font_scale (superscript, subscript).
            case "font_scale":
                attrs.font_scale = value;
                break;
            case "scale":
`
    ],
    [
      '    if (v === "superscript")\n        return 0.5;\n    if (v === "subscript")\n        return -0.5;\n',
      code`
    // Dez patch: the names stay, for the shift that the font of the text
    // before the run gives (dez-faces.js).
    if (v === "superscript" || v === "subscript")
        return v;
`
    ]
  ],
  'dist/mobject/text/pango/markup-parser.d.ts': [
    [
      '    baseline_shift?: number;\n',
      code`
    baseline_shift?: number | "superscript" | "subscript";
    font_scale?: string;
`
    ]
  ],
  'dist/mobject/text/pango/font-loader.js': [
    [
      'import * as opentypeNs from "opentype.js";\n',
      code`
import * as opentypeNs from "opentype.js";
import { RunFaces, fontFaces } from "./dez-faces.js";
`
    ],
    [
      '    return opentype.parse(buffer);\n',
      code`
    // Dez patch: parse each glyph when a text first draws it. A CJK font has
    // some 65,000 glyphs: a parse of all of them takes some 250 MB of the
    // heap, and a run has 512 MB, so the three CJK faces of the chain would
    // stop each run that draws text.
    return opentype.parse(buffer, { lowMemory: true });
`
    ],
    [
      '        runs = [{ text, start: 0, end: text.length, styles: {} }];\n    }\n    for (let charIndex = 0;',
      code`
        runs = [{ text, start: 0, end: text.length, styles: {} }];
    }
    // Dez patch: the face, the size, and the shift of each run (dez-faces.js).
    const runFaces = new RunFaces(options.faces ?? fontFaces(fontList), runs, fontSize);
    for (let charIndex = 0;`
    ],
    [
      [
        '        const { font, fontIndex, glyphIndex } = selectFont(fontList, char);',
        '        const scale = fontSize / (font.unitsPerEm || 1000);',
        '        const glyph = font.glyphs.get(glyphIndex);',
        '        const glyphY = y + lineIndex * lineSpacing;',
        ''
      ].join('\n'),
      code`
        const { font, fontIndex, glyphIndex, size, rise } = runFaces.place(runIndex, char);
        const scale = size / (font.unitsPerEm || 1000);
        const glyph = font.glyphs.get(glyphIndex);
        const glyphY = y + lineIndex * lineSpacing - rise;
`
    ],
    ['path: glyphPathData(font, glyphIndex, fontSize),', 'path: glyphPathData(font, glyphIndex, size),'],
    ['path: glyphPathData(font, 0, fontSize),', 'path: glyphPathData(font, 0, size),']
  ],
  'dist/mobject/text/pango/svg-renderer.js': [
    [
      'resolveDefaultFontPaths, parseFontFromBuffer, } from "./font-loader.js";\n',
      code`
resolveDefaultFontPaths, parseFontFromBuffer, getGlyphPath, } from "./font-loader.js";
import { RunFaces, checkFontEntries, faceFamilies, fontFacePath, rendererFaces } from "./dez-faces.js";
`
    ],
    ['        this.fonts = loadFontsSync(fontPaths);\n', '        this.fonts = loadFontsSync(fontPaths.map(fontFacePath));\n'],
    [
      'const glyphPositions = getTextPaths(fonts, text, 0, 0, fontSize, { runs, lineSpacing });',
      'const glyphPositions = getTextPaths(fonts, text, 0, 0, fontSize, { runs, lineSpacing, faces: rendererFaces(this) });'
    ],
    [
      [
        '            let yOffset = baselineY + padding + glyph.y;',
        '            if (style.baseline_shift) {',
        '                yOffset += style.baseline_shift * fontSize;',
        '            }',
        ''
      ].join('\n'),
      code`
            // Dez patch: getTextPaths places the glyph of a shifted run (sub,
            // sup) itself, and up is the other sign in SVG.
            const yOffset = baselineY + padding + glyph.y;
`
    ],
    [CONFIGURE_FONTS_DOC, CONFIGURE_FONTS_DOC_PATCHED],
    [
      '    configuredFontPaths = fontPaths !== null && fontPaths.length > 0 ? [...fontPaths] : null;\n',
      code`
    if (fontPaths !== null)
        checkFontEntries(fontPaths);
    configuredFontPaths = fontPaths !== null && fontPaths.length > 0 ? [...fontPaths] : null;
`
    ],
    ['    return configuredFontPaths ?? resolveDefaultFontPaths();\n', '    return configuredFontPaths?.map(fontFacePath) ?? resolveDefaultFontPaths();\n'],
    [
      'return preloadFonts(fontPaths === undefined ? getDefaultFontPaths() : [...fontPaths]);',
      'return preloadFonts(fontPaths === undefined ? getDefaultFontPaths() : fontPaths.map(fontFacePath));'
    ],
    [
      '        defaultRenderer.loadFontsSync(getDefaultFontPaths());\n',
      '        defaultRenderer.loadFontsSync(configuredFontPaths ?? resolveDefaultFontPaths());\n'
    ],
    [
      '/** Convenience synchronous markup-to-SVG renderer',
      code`
/**
 * Dez patch: the families of the font chain, for Text.font_list() (the
 * warning about a font name that no face has), with the names of Pango
 * "Sans" (the chain) and "Monospace" (when a face is fixed-pitch).
 */
export function getConfiguredFontFamilies() {
    const faces = rendererFaces(getDefaultPangoRenderer());
    return [...faceFamilies(faces), "Sans", ...(faces.some((face) => face.monospace) ? ["Monospace"] : [])];
}
/**
 * Dez patch: the glyphs of the text of an SVG <text> node, with the font
 * chain. MathJax writes such a node for each character that its TeX fonts
 * lack (an accented letter of \text{...}, a check mark, \mathbb{1}). Gives
 * the outline of each glyph at its place, from x = 0 on the baseline y = 0
 * (SVG coordinates), and the width of the text.
 */
export function layoutSvgText(text, options = {}) {
    const fontSize = options.fontSize ?? DEFAULT_FONT_SIZE;
    const runs = [{ text, start: 0, end: text.length, styles: { font_family: options.fontFamily, font_weight: options.fontWeight } }];
    const faces = new RunFaces(rendererFaces(getDefaultPangoRenderer()), runs, fontSize);
    const paths = [];
    let width = 0;
    // By code point: a character outside the BMP (U+1D7D9 of \mathbb{1}) is
    // two UTF-16 units.
    for (const char of text) {
        const { font, glyphIndex, size, rise } = faces.place(0, char);
        const glyph = getGlyphPath(font, glyphIndex, width, -rise, size);
        if (glyph === null)
            continue;
        if (glyph.path !== "")
            paths.push(glyph.path);
        width += glyph.advanceWidth;
    }
    return { paths, width };
}
/** Convenience synchronous markup-to-SVG renderer`
    ]
  ],
  'dist/mobject/text/pango/svg-renderer.d.ts': [
    [
      '    fontPaths?: string[];\n',
      code`
    fontPaths?: (string | FontFaceSpec)[];
`
    ],
    ['    fontPaths: string[] | null;\n', '    fontPaths: (string | FontFaceSpec)[] | null;\n'],
    ['    loadFontsSync(fontPaths?: string[]): Font[];\n', '    loadFontsSync(fontPaths?: (string | FontFaceSpec)[]): Font[];\n'],
    ['    loadFonts(fontPaths?: string[]): Promise<Font[]>;\n', '    loadFonts(fontPaths?: (string | FontFaceSpec)[]): Promise<Font[]>;\n'],
    [
      '/**\n * Set the font chain used by every subsequently created',
      code`
/**
 * Dez patch: a face of the font chain. The family and the weight default to
 * the name ID 1 and the OS/2 weight of the file. A face whose fallback is
 * false draws only text that names its family.
 */
export interface FontFaceSpec {
    path: string;
    family?: string;
    weight?: number;
    fallback?: boolean;
}
/**
 * Set the font chain used by every subsequently created`
    ],
    [CONFIGURE_FONTS_DOC, CONFIGURE_FONTS_DOC_PATCHED],
    [
      'export declare function configure_fonts(fontPaths: readonly string[] | null): void;',
      'export declare function configure_fonts(fontPaths: readonly (string | FontFaceSpec)[] | null): void;'
    ],
    [
      'export declare function preload_fonts(fontPaths?: readonly string[]): Promise<Font[]>;',
      'export declare function preload_fonts(fontPaths?: readonly (string | FontFaceSpec)[]): Promise<Font[]>;'
    ],
    [
      '/** Convenience synchronous markup-to-SVG renderer',
      code`
/** Dez patch: the families of the font chain, for Text.font_list(). */
export declare function getConfiguredFontFamilies(): string[];
/** Dez patch: the glyphs of the text of an SVG <text> node, with the font chain. */
export declare function layoutSvgText(text: string, options?: {
    fontSize?: number;
    fontFamily?: string;
    fontWeight?: string | number;
}): {
    paths: string[];
    width: number;
};
/** Convenience synchronous markup-to-SVG renderer`
    ]
  ],
  'dist/mobject/text/pango/index.d.ts': [
    [
      'type PangoRendererOptions, type RenderOptions, } from "./svg-renderer.js";',
      'type PangoRendererOptions, type RenderOptions, type FontFaceSpec, } from "./svg-renderer.js";'
    ]
  ],
  'dist/mobject/text/text_mobject.js': [
    [
      'import { renderMarkupToSVGString } from "./pango/svg-renderer.js";',
      'import { getConfiguredFontFamilies, renderMarkupToSVGString } from "./pango/svg-renderer.js";'
    ],
    [
      '        // Font discovery is not available in the PangoJS port; return empty.\n        return [];\n',
      '        // Dez patch: the families of the font chain.\n        return getConfiguredFontFamilies();\n'
    ],
    [
      '    static font_list() {\n        return [];\n',
      '    static font_list() {\n        // Dez patch: the families of the font chain.\n        return getConfiguredFontFamilies();\n'
    ]
  ],
  'dist/mobject/text/tex_mobject.js': [
    [
      'export const TEX_MOB_SCALE_FACTOR = 0.008;\n',
      code`
export const TEX_MOB_SCALE_FACTOR = 0.008;
// Dez patch: the environments that LaTeX sets in display style, as the
// align* of MathTex. MathJax sets the formula of another one (center of Tex,
// none of BulletedList) inline.
const DISPLAY_ENVIRONMENTS = new Set([
    "align", "align*", "equation", "equation*", "gather", "gather*", "multline", "multline*",
    "displaymath", "eqnarray", "eqnarray*", "flalign", "flalign*",
]);
function isDisplayEnvironment(environment) {
    return typeof environment === "string" && DISPLAY_ENVIRONMENTS.has(environment);
}
`
    ],
    [
      'const svg_string = texToSvgCached(this._get_modified_expression(texString));',
      'const svg_string = texToSvgCached(this._get_modified_expression(texString), { display: isDisplayEnvironment(tex_environment) });'
    ],
    [
      'const probeSvg = texToSvgCached(joined.joined_string.trim());',
      'const probeSvg = texToSvgCached(joined.joined_string.trim(), { display: isDisplayEnvironment(tex_environment) });'
    ]
  ],
  'dist/mobject/svg/svg_mobject.js': [
    [
      'import { Polygon, Rectangle, RoundedRectangle } from "../geometry/polygram.js";\n',
      code`
import { Polygon, Rectangle, RoundedRectangle } from "../geometry/polygram.js";
import { layoutSvgText } from "../text/pango/svg-renderer.js";
`
    ],
    [
      [
        '        const mob = this._mob_from_svg_node(tag, attrs, totalTransform);',
        '        if (mob !== null) {',
        ''
      ].join('\n'),
      code`
        // Dez patch: a <text> node gives a mobject for each of its glyphs.
        const mobs = tag === "text"
            ? this._mobs_from_svg_text(node, attrs, totalTransform)
            : [this._mob_from_svg_node(tag, attrs, totalTransform)];
        for (const mob of mobs) {
            if (mob === null)
                continue;
`
    ],
    [
      '    _mob_from_svg_node(tag, attrs, transform) {\n',
      code`
    // Dez patch: the glyphs of a <text> node, with the font chain at the
    // font-size of the node, placed by its x, y, and text-anchor, each a path
    // with the fill and the stroke of the node.
    _mobs_from_svg_text(node, attrs, transform) {
        const text = svg_text_content(node.text ?? "");
        if (text === "")
            return [];
        const layout = layoutSvgText(text, {
            fontSize: parse_svg_float(attrs["font-size"], 16),
            fontFamily: attrs["font-family"],
            fontWeight: attrs["font-weight"],
        });
        const anchor = attrs["text-anchor"];
        const shift = anchor === "middle" ? layout.width / 2 : anchor === "end" ? layout.width : 0;
        const place = multiply_affine(transform, { a: 1, b: 0, c: 0, d: 1, e: parse_svg_float(attrs["x"], 0) - shift, f: parse_svg_float(attrs["y"], 0) });
        return layout.paths.map((d) => this._mob_from_svg_node("path", { ...attrs, d }, place));
    }
    _mob_from_svg_node(tag, attrs, transform) {
`
    ],
    [
      '        const lt = xml.indexOf("<", i);\n        if (lt === -1)\n            break;\n',
      code`
        const lt = xml.indexOf("<", i);
        if (lt === -1)
            break;
        // Dez patch: the characters of a <text> node (_mobs_from_svg_text).
        if (lt > i)
            add_svg_text(stack, xml.slice(i, lt));
`
    ],
    [
      '/** Parse an SVG/XML string into a lightweight element tree. */\n',
      code`
// Dez patch: the characters between the tags of a <text> node, and of its
// <tspan> nodes, go into the text field of the <text> node; the others are
// dropped.
function add_svg_text(stack, raw) {
    for (let k = stack.length - 1; k > 0; k -= 1) {
        if (stack[k].tag === "text") {
            stack[k].text = (stack[k].text ?? "") + decode_svg_entities(raw);
            return;
        }
    }
}
// Dez patch: the spaces of a <text> node, as SVG keeps them by default (no
// xml:space): no line breaks, a tab is a space, no space at the ends, and no
// two spaces in a row.
function svg_text_content(text) {
    return text.replace(/[\r\n]/g, "").replace(/\t/g, " ").trim().replace(/ {2,}/g, " ");
}
/** Parse an SVG/XML string into a lightweight element tree. */
`
    ]
  ],
  'dist/mobject/svg/svg_mobject.d.ts': [
    [
      '    children: SvgXmlNode[];\n}\n',
      code`
    children: SvgXmlNode[];
    /** Dez patch: the characters of a <text> node. */
    text?: string;
}
`
    ],
    [
      '    _mob_from_svg_node(tag: string, attrs: Record<string, string>, transform: AffineMatrix): VMobject | null;\n',
      code`
    /** Dez patch: the glyphs of a <text> node. */
    _mobs_from_svg_text(node: SvgXmlNode, attrs: Record<string, string>, transform: AffineMatrix): (VMobject | null)[];
    _mob_from_svg_node(tag: string, attrs: Record<string, string>, transform: AffineMatrix): VMobject | null;
`
    ]
  ]
};

/**
 * The patched files of the Wanim package, by path in the package, and Dez's
 * module of the faces. `read` gives the text of a file of the package as npm
 * has it.
 */
export function wanimPatches(read) {
  const files = { [FACES_MODULE]: readFileSync(new URL('./wanim-patches/dez-faces.js', import.meta.url), 'utf8') };
  for (const [path, edits] of Object.entries(PATCHES)) {
    files[path] = edits.reduce((text, [anchor, replacement]) => replaceOnce(text, anchor, replacement, path), read(path));
  }
  return files;
}

/**
 * `text` with its one copy of `anchor` replaced by `replacement`. Throws
 * when `text` has no copy of `anchor`, or more than one: the file is not
 * the one that the patch was written for.
 */
export function replaceOnce(text, anchor, replacement, path) {
  const at = text.indexOf(anchor);
  const count = at === -1 ? 0 : text.indexOf(anchor, at + 1) === -1 ? 1 : 2;
  if (count !== 1) {
    throw new Error(
      `${path} of Wanim has ${count === 0 ? 'no' : 'more than one'} copy of the anchor ${JSON.stringify(anchor.split('\n')[0])} of a patch: check scripts/wanim-patches.js against the new version by hand.`
    );
  }
  return text.slice(0, at) + replacement + text.slice(at + anchor.length);
}
