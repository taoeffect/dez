// The font faces of Wanim's text, a module that Dez adds to Wanim at
// vendoring (scripts/wanim-patches.js writes it as
// dist/mobject/text/pango/dez-faces.js; font-loader.js and svg-renderer.js
// import it). Wanim 0.1.3 draws each character with the first font of its
// chain that has it, at one size: so `<b>` and the `weight` and `font`
// options of a `Text` draw no other face, and `<sub>`, `<sup>`, `<big>`, and
// `<small>` no other size.
//
// Here a font of the chain is a face: a family, a weight, and whether it
// draws the characters that the families before it lack (`fallback`). The
// faces of one run of text are tried in this order: the families that the
// run names (`font_family` or `face` of a span; the `font` option of a
// `Text` gives a `font_family`), then each family that is a fallback, in
// the order of the chain. In a family, the face with the nearest weight
// goes first. A run draws at its size, and a sub or a sup run at the size
// and the shift that the font before it gives in its OS/2 table, as Pango
// does.

// The size and the shift of a sub or a sup run, in em of the text before
// it, for a font with no OS/2 values: the size of Pango (1/1.2), and the
// shifts that most fonts carry (Noto, JetBrains Mono, Bebas Neue).
const DEFAULT_SCRIPT_SIZE = 1 / 1.2;
const DEFAULT_SUPERSCRIPT_RISE = 0.35;
const DEFAULT_SUBSCRIPT_DROP = 0.075;

// The CSS weight names of an SVG `font-weight`. Pango's weight names are
// numbers when the markup parser gives them.
const WEIGHT_NAMES = { normal: 400, bold: 700, bolder: 700, lighter: 300 };

/** The path of an entry of `configure_fonts`: a path, or a face. */
export function fontFacePath(entry) {
    return typeof entry === "string" ? entry : entry.path;
}

/** Throws when an entry of `configure_fonts` is not a path or a face. */
export function checkFontEntries(entries) {
    for (const entry of entries) {
        if (typeof entry === "string")
            continue;
        const good = entry !== null &&
            typeof entry === "object" &&
            typeof entry.path === "string" &&
            (entry.family === undefined || typeof entry.family === "string") &&
            (entry.weight === undefined || Number.isFinite(entry.weight)) &&
            (entry.fallback === undefined || typeof entry.fallback === "boolean");
        if (!good) {
            throw new TypeError("configure_fonts takes the path of a font file, or a face { path, family?, weight?, fallback? }: " +
                `${JSON.stringify(entry)} is not one.`);
        }
    }
}

// The face of one font: the family and the weight of an entry of
// `configure_fonts` (a face), or else of the font's own name and OS/2
// tables. The family of a font is its name ID 1 ("Noto Sans Light"), as
// fontconfig gives it.
function fontFace(font, entry, index) {
    const face = typeof entry === "string" || entry === undefined ? {} : entry;
    return {
        font,
        index,
        family: face.family ?? font.getEnglishName("fontFamily") ?? "",
        weight: face.weight ?? (font.tables.os2?.usWeightClass || 400),
        fallback: face.fallback ?? true,
        monospace: Boolean(font.tables.post?.isFixedPitch),
    };
}

function facesOf(fonts, entries) {
    const aligned = entries !== null && entries.length === fonts.length;
    return fonts.map((font, index) => fontFace(font, aligned ? entries[index] : undefined, index));
}

const RENDERER_FACES = new WeakMap();
const FONT_FACES = new WeakMap();

/**
 * The faces of a `PangoRenderer`: one for each font of `renderer.fonts`,
 * with the family and the weight of its entry in `renderer.fontPaths`
 * when the renderer loaded each entry. A browser run can skip a font that
 * does not load; the faces then come from the fonts alone. A load gives
 * `renderer.fonts` a new list, so the list is the key of the cache.
 */
export function rendererFaces(renderer) {
    let faces = RENDERER_FACES.get(renderer.fonts);
    if (faces === undefined) {
        faces = facesOf(renderer.fonts, renderer.fontPaths);
        RENDERER_FACES.set(renderer.fonts, faces);
    }
    return faces;
}

/** The faces of a list of fonts, from their own tables. */
export function fontFaces(fonts) {
    let faces = FONT_FACES.get(fonts);
    if (faces === undefined) {
        faces = facesOf(fonts, null);
        FONT_FACES.set(fonts, faces);
    }
    return faces;
}

/** The families of a list of faces, in their order. */
export function faceFamilies(faces) {
    return [...new Set(faces.map((face) => face.family).filter((family) => family !== ""))];
}

function runWeight(weight) {
    if (typeof weight === "number" && Number.isFinite(weight))
        return weight;
    if (typeof weight === "string") {
        const value = weight.trim().toLowerCase();
        return WEIGHT_NAMES[value] ?? (parseInt(value, 10) || 400);
    }
    return 400;
}

// The faces of a family, nearest weight first. Of two faces at the same
// distance, a weight above 500 takes the heavier one and the others the
// lighter one, as the CSS font matching does.
function byNearestWeight(faces, weight) {
    return [...faces].sort((first, second) => {
        const distance = Math.abs(first.weight - weight) - Math.abs(second.weight - weight);
        if (distance !== 0)
            return distance;
        return weight > 500 ? second.weight - first.weight : first.weight - second.weight;
    });
}

// The order in which a run tries the faces. `font_family` is a list of
// names, as "Noto Sans Light" or "Times New Roman, FZShuSong, sans-serif"
// (Wanim's default): a name that is no family of the chain does nothing,
// and the generic name `monospace` names each family with a fixed-pitch
// face. A face that is no fallback draws only for a run that names its
// family.
function faceChain(faces, styles) {
    const families = new Map();
    for (const face of faces) {
        const key = face.family.toLowerCase();
        families.set(key, [...(families.get(key) ?? []), face]);
    }
    const order = [];
    const add = (family) => {
        if (family !== undefined && !order.includes(family))
            order.push(family);
    };
    const names = String(styles.font_family ?? "")
        .split(",")
        .map((name) => name.trim().replace(/^["']|["']$/g, "").toLowerCase())
        .filter((name) => name !== "");
    for (const name of names) {
        if (name === "monospace") {
            for (const family of families.values())
                if (family.some((face) => face.monospace))
                    add(family);
        }
        else {
            add(families.get(name));
        }
    }
    const named = [...order];
    for (const family of families.values())
        if (family.some((face) => face.fallback))
            add(family);
    const weight = runWeight(styles.font_weight);
    return order.flatMap((family) => byNearestWeight(named.includes(family) ? family : family.filter((face) => face.fallback), weight));
}

// A value of the OS/2 table of a font, in em, or `fallback` when the font
// has none.
function os2Em(font, key, fallback) {
    const value = font.tables.os2?.[key];
    return value ? value / (font.unitsPerEm || 1000) : fallback;
}

/**
 * The faces, the sizes, and the shifts of the runs of one text. `place`
 * gives the face of a character of a run, with its glyph, its size, and its
 * rise (up is positive) above the baseline.
 */
export class RunFaces {
    constructor(faces, runs, fontSize) {
        this.faces = faces;
        this.runs = runs;
        this.fontSize = fontSize;
        this.chains = new Map();
        // The font and the size of the last character outside a sub or a sup
        // run: Pango takes the size and the shift of a script from the text
        // before it.
        this.base = null;
    }
    place(runIndex, char) {
        const styles = this.runs[runIndex]?.styles ?? {};
        let chain = this.chains.get(runIndex);
        if (chain === undefined) {
            chain = faceChain(this.faces, styles);
            this.chains.set(runIndex, chain);
        }
        let face = chain[0] ?? this.faces[0];
        let glyphIndex = 0;
        for (const candidate of chain) {
            const index = candidate.font.charToGlyphIndex(char);
            if (index !== 0) {
                face = candidate;
                glyphIndex = index;
                break;
            }
        }
        let size = this.fontSize * (Number(styles.scale) || 1);
        const script = styles.font_scale === "superscript" || styles.font_scale === "subscript";
        const base = this.base ?? { font: face.font, size };
        if (script) {
            const key = styles.font_scale === "superscript" ? "ySuperscriptYSize" : "ySubscriptYSize";
            size *= os2Em(base.font, key, DEFAULT_SCRIPT_SIZE);
        }
        else {
            this.base = { font: face.font, size };
        }
        let rise = 0;
        const shift = styles.baseline_shift;
        if (shift === "superscript")
            rise = base.size * os2Em(base.font, "ySuperscriptYOffset", DEFAULT_SUPERSCRIPT_RISE);
        else if (shift === "subscript")
            rise = -base.size * os2Em(base.font, "ySubscriptYOffset", DEFAULT_SUBSCRIPT_DROP);
        else if (typeof shift === "number")
            rise = shift * this.fontSize;
        return { font: face.font, fontIndex: face.index, glyphIndex, size, rise };
    }
}
