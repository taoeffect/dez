// Port of manim.mobject.text.text_mobject (Text, MarkupText, Paragraph,
// TextSetting). Pango rendering is provided by the TypeScript port of PangoJS
// under ./pango (opentype.js glyph outlines -> SVG string), and the SVG is
// converted to VMobject points by SVGMobject (svg_string support).
import { bump_mobject_geometry_epoch } from "../../utils/render_epoch.js";
import { DEFAULT_FONT_SIZE, NORMAL } from "../../constants.js";
import { ManimColor, WHITE, color_gradient } from "../../utils/color/core.js";
import { VGroup } from "../types/vectorized_mobject.js";
import { SVGMobject, close_path_contours } from "../svg/svg_mobject.js";
import { Dot } from "../geometry/arc.js";
import { pointRows } from "../../utils/arrays.js";
import { getConfiguredFontFamilies, renderMarkupToSVGString } from "./pango/svg-renderer.js";
export const TEXT_MOB_SCALE_FACTOR = 0.05;
export const DEFAULT_LINE_SPACING_SCALE = 0.3;
export const TEXT2SVG_ADJUSTMENT_FACTOR = 4.8;
// Pango interprets the font size in points and converts to device units at the
// default 96 dpi resolution (96/72 = 4/3); manimpango's SVG therefore carries
// glyphs whose em is `font_size / TEXT2SVG_ADJUSTMENT_FACTOR * 4/3`. The
// PangoJS port works in em units directly, so scale the requested size by this
// factor to match real manim's glyph dimensions. Line spacing, in contrast, is
// used by Pango verbatim in device units (no point conversion).
export const PANGO_POINT_TO_PX_FACTOR = 96 / 72;
export const PANGO_WEIGHT_MAP = {
    THIN: "100",
    ULTRALIGHT: "200",
    LIGHT: "300",
    SEMILIGHT: "350",
    BOOK: "380",
    NORMAL: "normal",
    MEDIUM: "500",
    SEMIBOLD: "600",
    BOLD: "bold",
    ULTRABOLD: "800",
    HEAVY: "900",
    ULTRAHEAVY: "1000",
};
export const PANGO_SLANT_MAP = {
    NORMAL: "normal",
    ITALIC: "italic",
    OBLIQUE: "oblique",
};
/** Shared `_close_glyph_contours` implementation for Text / MarkupText: the
 * per-path closing lives in `close_path_contours` (svg_mobject), which the
 * `close_path_contours` option applies once per cached glyph outline. */
function closeGlyphContours(mob) {
    for (const each of mob)
        close_path_contours(each);
}
function get_pango_attrs_markup(font, weight, slant) {
    const attrs = [];
    if (font)
        attrs.push(`font_family="${font}"`);
    const weightStr = (weight ?? "").toUpperCase();
    if (weightStr && weightStr in PANGO_WEIGHT_MAP)
        attrs.push(`weight="${PANGO_WEIGHT_MAP[weightStr]}"`);
    const slantStr = (slant ?? "").toUpperCase();
    if (slantStr && slantStr in PANGO_SLANT_MAP)
        attrs.push(`style="${PANGO_SLANT_MAP[slantStr]}"`);
    return attrs;
}
function escapeHtml(value) {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#x27;");
}
/** Local replacement for manimpango.TextSetting. */
export class TextSetting {
    start;
    end;
    font;
    slant;
    weight;
    color;
    line_num;
    constructor(start, end, options = {}) {
        this.start = start;
        this.end = end;
        this.font = options.font ?? "";
        this.slant = options.slant ?? "NORMAL";
        this.weight = options.weight ?? "NORMAL";
        this.color = options.color ?? "WHITE";
        this.line_num = options.line_num ?? -1;
    }
    clone() {
        return new TextSetting(this.start, this.end, {
            font: this.font,
            slant: this.slant,
            weight: this.weight,
            color: this.color,
            line_num: this.line_num,
        });
    }
}
/** Remove unwanted invisible characters (zero-radius Dots) from a mobject. */
export function remove_invisible_chars(mobject) {
    const mobject_without_dots = new VGroup();
    const first = mobject.__getitem__(0);
    if (first instanceof VGroup) {
        for (const submob of mobject.submobjects) {
            mobject_without_dots.add(new VGroup(...submob.submobjects.filter((k) => !(k instanceof Dot))));
        }
    }
    else {
        mobject_without_dots.add(...mobject.submobjects.filter((k) => !(k instanceof Dot)));
    }
    return mobject_without_dots;
}
export class Text extends SVGMobject {
    line_spacing;
    font;
    _font_size;
    slant;
    weight;
    gradient;
    tab_width;
    t2c;
    t2f;
    t2g;
    t2s;
    t2w;
    original_text;
    disable_ligatures;
    text;
    chars;
    initial_height = 0;
    static font_list() {
        // Dez patch: the families of the font chain.
        return getConfiguredFontFamilies();
    }
    constructor(text, options = {}) {
        const { fill_opacity = 1.0, stroke_width = 0, color = null, font_size = DEFAULT_FONT_SIZE, line_spacing = -1, font = "", slant = NORMAL, weight = NORMAL, t2c: t2cOption = null, t2f: t2fOption = null, t2g: t2gOption = null, t2s: t2sOption = null, t2w: t2wOption = null, gradient = null, tab_width = 4, warn_missing_font = true, disable_ligatures = false, height = null, width = null, should_center = true, use_svg_cache = false, ...kwargs } = options;
        super({
            ...kwargs,
            svg_string: null,
            close_path_contours: true,
            fill_opacity,
            stroke_width,
            height: height ?? null,
            width: width ?? null,
            should_center,
            use_svg_cache,
        });
        let resolvedFont = font;
        if (resolvedFont && warn_missing_font) {
            const fontsList = Text.font_list();
            if (resolvedFont.toLowerCase() === "sans-serif")
                resolvedFont = "sans";
            if (!fontsList.includes(resolvedFont)) {
                if (fontsList.includes(resolvedFont.charAt(0).toUpperCase() + resolvedFont.slice(1))) {
                    resolvedFont = resolvedFont.charAt(0).toUpperCase() + resolvedFont.slice(1);
                }
                else if (fontsList.includes(resolvedFont.toLowerCase())) {
                    resolvedFont = resolvedFont.toLowerCase();
                }
                else {
                    console.warn(`Font ${resolvedFont} not in ${JSON.stringify(fontsList)}.`);
                }
            }
        }
        this.line_spacing = line_spacing;
        this.font = resolvedFont;
        this._font_size = Number(font_size);
        this.slant = slant;
        this.weight = weight;
        this.gradient = gradient;
        this.tab_width = tab_width;
        let t2c = t2cOption ?? {};
        let t2f = t2fOption ?? {};
        let t2g = t2gOption ?? {};
        let t2s = t2sOption ?? {};
        let t2w = t2wOption ?? {};
        t2c = kwargs["text2color"] ?? t2c;
        t2f = kwargs["text2font"] ?? t2f;
        t2g = kwargs["text2gradient"] ?? t2g;
        t2s = kwargs["text2slant"] ?? t2s;
        t2w = kwargs["text2weight"] ?? t2w;
        this.t2c = Object.fromEntries(Object.entries(t2c).map(([key, value]) => [key, new ManimColor(value).to_hex()]));
        this.t2f = t2f;
        this.t2g = t2g;
        this.t2s = t2s;
        this.t2w = t2w;
        this.original_text = text;
        this.disable_ligatures = disable_ligatures;
        let text_without_tabs = text;
        if (text.includes("\t"))
            text_without_tabs = text.replace(/\t/g, " ".repeat(this.tab_width));
        this.text = text_without_tabs;
        if (this.line_spacing === -1) {
            this.line_spacing = this._font_size + this._font_size * DEFAULT_LINE_SPACING_SCALE;
        }
        else {
            this.line_spacing = this._font_size + this._font_size * this.line_spacing;
        }
        const parsed_color = color ? new ManimColor(color) : new ManimColor(WHITE);
        const svg_string = this._text2svg(parsed_color.to_hex());
        // Re-run the SVG-string construction with the rendered markup.
        this._svg_string = svg_string;
        this.generate_mobject();
        this.move_into_position();
        this.text = text;
        if (this.disable_ligatures) {
            this.submobjects = [...this._gen_chars().submobjects];
            bump_mobject_geometry_epoch();
        }
        this.chars = new VGroup(...this.submobjects);
        this.text = text_without_tabs.replace(/ /g, "").replace(/\n/g, "");
        // Glyph contours are already closed by `path_to_mobject` (and cached per
        // `d`); only fall back to closing here for unusual subclasses.
        if (!this._close_path_contours)
            this._close_glyph_contours();
        if (height === null && width === null) {
            this.scale(TEXT_MOB_SCALE_FACTOR);
        }
        this.initial_height = this.height;
    }
    _close_glyph_contours() {
        closeGlyphContours(this);
    }
    __repr__() {
        return `Text(${JSON.stringify(this.original_text)})`;
    }
    toString() {
        return this.__repr__();
    }
    get font_size() {
        return ((this.height / this.initial_height / TEXT_MOB_SCALE_FACTOR) *
            2.4 *
            (this._font_size / DEFAULT_FONT_SIZE));
    }
    set font_size(font_val) {
        if (font_val <= 0) {
            const error = new Error("font_size must be greater than 0.");
            error.name = "ValueError";
            throw error;
        }
        this.scale(font_val / this.font_size);
    }
    _gen_chars() {
        const chars = new VGroup();
        let submobjects_char_index = 0;
        for (let char_index = 0; char_index < this.text.length; char_index += 1) {
            if (/\s/.test(this.text[char_index])) {
                const space = new Dot([0, 0, 0], 0, 0, 0, WHITE, { stroke_opacity: 0 });
                if (char_index === 0) {
                    space.move_to(this.submobjects[submobjects_char_index].get_center());
                }
                else {
                    space.move_to(this.submobjects[submobjects_char_index - 1].get_center());
                }
                chars.add(space);
            }
            else {
                chars.add(this.submobjects[submobjects_char_index]);
                submobjects_char_index += 1;
            }
        }
        return chars;
    }
    _find_indexes(word, text) {
        const temp = word.match(/^\[([0-9-]*):([0-9-]*)\]$/);
        if (temp) {
            let start = temp[1] !== "" ? parseInt(temp[1], 10) : 0;
            let end = temp[2] !== "" ? parseInt(temp[2], 10) : text.length;
            start = start < 0 ? text.length + start : start;
            end = end < 0 ? text.length + end : end;
            return [[start, end]];
        }
        const indexes = [];
        let index = text.indexOf(word);
        while (index !== -1) {
            indexes.push([index, index + word.length]);
            index = text.indexOf(word, index + word.length);
        }
        return indexes;
    }
    _merge_settings(left_setting, right_setting, default_args) {
        const contained = right_setting.end < left_setting.end;
        const new_setting = contained ? left_setting.clone() : right_setting.clone();
        new_setting.start = contained ? right_setting.end : left_setting.end;
        left_setting.end = right_setting.start;
        if (!contained)
            right_setting.end = new_setting.start;
        for (const arg of Object.keys(default_args)) {
            const left = left_setting[arg];
            const right = right_setting[arg];
            const defaultValue = default_args[arg];
            if (left !== defaultValue && right !== defaultValue) {
                const error = new Error(`Ambiguous style for text '${this.text.slice(right_setting.start, right_setting.end)}': '${arg}' cannot be both '${String(left)}' and '${String(right)}'.`);
                error.name = "ValueError";
                throw error;
            }
            right_setting[arg] = left !== defaultValue ? left : right;
        }
        return new_setting;
    }
    _get_settings_from_t2xs(t2xs, default_args) {
        const settings = [];
        const t2xwords = new Set();
        for (const [t2x] of t2xs)
            for (const key of Object.keys(t2x))
                t2xwords.add(key);
        for (const word of t2xwords) {
            const settingArgs = {};
            for (const [t2x, arg] of t2xs) {
                settingArgs[arg] = word in t2x ? String(t2x[word]) : String(default_args[arg]);
            }
            for (const [start, end] of this._find_indexes(word, this.text)) {
                settings.push(new TextSetting(start, end, settingArgs));
            }
        }
        return settings;
    }
    _get_settings_from_gradient(default_args) {
        const settings = [];
        const args = { ...default_args };
        if (this.gradient) {
            const colors = color_gradient([...this.gradient], this.text.length);
            for (let i = 0; i < this.text.length; i += 1) {
                args["color"] = colors[i]?.to_hex();
                settings.push(new TextSetting(i, i + 1, args));
            }
        }
        for (const [word, gradient] of Object.entries(this.t2g)) {
            const colors = color_gradient([...gradient], word.length);
            for (const [start, end] of this._find_indexes(word, this.text)) {
                for (let i = start; i < end; i += 1) {
                    args["color"] = colors[i - start]?.to_hex();
                    settings.push(new TextSetting(i, i + 1, args));
                }
            }
        }
        return settings;
    }
    _text2settings(color) {
        const t2xs = [
            [this.t2f, "font"],
            [this.t2s, "slant"],
            [this.t2w, "weight"],
            [this.t2c, "color"],
        ];
        const default_args = {};
        for (const [, arg] of t2xs) {
            default_args[arg] = arg === "color" ? color : this[arg];
        }
        let settings = this._get_settings_from_t2xs(t2xs, default_args);
        settings.push(...this._get_settings_from_gradient(default_args));
        settings.sort((a, b) => a.start - b.start);
        for (let index = 0; index < settings.length; index += 1) {
            if (index + 1 === settings.length)
                break;
            const setting = settings[index];
            const next_setting = settings[index + 1];
            if (setting.end > next_setting.start) {
                const new_setting = this._merge_settings(setting, next_setting, default_args);
                let new_index = index + 1;
                while (new_index < settings.length && settings[new_index].start < new_setting.start) {
                    new_index += 1;
                }
                settings.splice(new_index, 0, new_setting);
            }
        }
        const temp_settings = [...settings];
        let start = 0;
        for (const setting of settings) {
            if (setting.start !== start) {
                temp_settings.push(new TextSetting(start, setting.start, default_args));
            }
            start = setting.end;
        }
        if (start !== this.text.length) {
            temp_settings.push(new TextSetting(start, this.text.length, default_args));
        }
        settings = temp_settings.sort((a, b) => a.start - b.start);
        let line_num = 0;
        if (/\n/.test(this.text)) {
            for (const [for_start, for_end] of this._find_indexes("\n", this.text)) {
                for (const setting of settings) {
                    if (setting.line_num === -1)
                        setting.line_num = line_num;
                    if (for_start < setting.end) {
                        line_num += 1;
                        const new_setting = setting.clone();
                        setting.end = for_end;
                        new_setting.start = for_end;
                        new_setting.line_num = line_num;
                        settings.push(new_setting);
                        settings.sort((a, b) => a.start - b.start);
                        break;
                    }
                }
            }
        }
        for (const setting of settings) {
            if (setting.line_num === -1)
                setting.line_num = line_num;
        }
        return settings;
    }
    _text_to_pango_markup(color) {
        const settings = this._text2settings(color);
        const result = [];
        for (const setting of settings) {
            const chunk = this.text.slice(setting.start, setting.end);
            if (chunk === "\n") {
                result.push("\n");
                continue;
            }
            const attrs = [];
            if (setting.color)
                attrs.push(`foreground="${setting.color}"`);
            attrs.push(...get_pango_attrs_markup(setting.font, setting.weight, setting.slant));
            result.push(`<span ${attrs.join(" ")}>${escapeHtml(chunk)}</span>`);
        }
        return result.join("");
    }
    _text2svg(color) {
        const markup = this._text_to_pango_markup(String(color));
        return renderMarkupToSVGString(markup, {
            fontSize: (this._font_size / TEXT2SVG_ADJUSTMENT_FACTOR) * PANGO_POINT_TO_PX_FACTOR,
            lineSpacing: this.line_spacing / TEXT2SVG_ADJUSTMENT_FACTOR,
            color: String(color),
        });
    }
    init_colors(propagate_colors = true) {
        super.init_colors(propagate_colors);
        return this;
    }
}
export class MarkupText extends SVGMobject {
    text;
    line_spacing;
    font;
    _font_size;
    slant;
    weight;
    gradient;
    tab_width;
    justify;
    original_text;
    disable_ligatures;
    chars;
    initial_height = 0;
    static font_list() {
        // Dez patch: the families of the font chain.
        return getConfiguredFontFamilies();
    }
    constructor(text, options = {}) {
        const { fill_opacity = 1, stroke_width = 0, color = null, font_size = DEFAULT_FONT_SIZE, line_spacing = -1, font = "", slant = NORMAL, weight = NORMAL, justify = false, gradient = null, tab_width = 4, height = null, width = null, should_center = true, disable_ligatures = false, warn_missing_font = true, ...kwargs } = options;
        super({
            ...kwargs,
            svg_string: null,
            close_path_contours: true,
            fill_opacity,
            stroke_width,
            height: height ?? null,
            width: width ?? null,
            should_center,
        });
        this.text = text;
        this.line_spacing = line_spacing;
        let resolvedFont = font;
        if (resolvedFont && warn_missing_font) {
            const fontsList = Text.font_list();
            if (resolvedFont.toLowerCase() === "sans-serif")
                resolvedFont = "sans";
            if (!fontsList.includes(resolvedFont)) {
                if (fontsList.includes(resolvedFont.charAt(0).toUpperCase() + resolvedFont.slice(1))) {
                    resolvedFont = resolvedFont.charAt(0).toUpperCase() + resolvedFont.slice(1);
                }
                else if (fontsList.includes(resolvedFont.toLowerCase())) {
                    resolvedFont = resolvedFont.toLowerCase();
                }
                else {
                    console.warn(`Font ${resolvedFont} not in ${JSON.stringify(fontsList)}.`);
                }
            }
        }
        this.font = resolvedFont;
        this._font_size = Number(font_size);
        this.slant = slant;
        this.weight = weight;
        this.gradient = gradient;
        this.tab_width = tab_width;
        this.justify = justify;
        this.original_text = text;
        this.disable_ligatures = disable_ligatures;
        let text_without_tabs = text;
        if (text.includes("\t"))
            text_without_tabs = text.replace(/\t/g, " ".repeat(this.tab_width));
        const colormap = this._extract_color_tags();
        if (colormap.length > 0) {
            console.warn('Using <color> tags in MarkupText is deprecated. Please use <span foreground="..."> instead.');
        }
        const gradientmap = this._extract_gradient_tags();
        if (this.line_spacing === -1) {
            this.line_spacing = this._font_size + this._font_size * DEFAULT_LINE_SPACING_SCALE;
        }
        else {
            this.line_spacing = this._font_size + this._font_size * this.line_spacing;
        }
        const parsed_color = color ? new ManimColor(color) : new ManimColor(WHITE);
        const svg_string = this._text2svg(parsed_color);
        this._svg_string = svg_string;
        this.generate_mobject();
        this.move_into_position();
        this.chars = new VGroup(...this.submobjects);
        this.text = text_without_tabs.replace(/ /g, "").replace(/\n/g, "");
        if (!this._close_path_contours)
            this._close_glyph_contours();
        if (this.gradient)
            this.set_color_by_gradient(...this.gradient);
        for (const col of colormap) {
            const group = this.chars.__getitem__({
                start: col.start - col.start_offset,
                stop: col.end - col.start_offset - col.end_offset,
            });
            group.set_color(this._parse_color(col.color));
        }
        for (const grad of gradientmap) {
            const group = this.chars.__getitem__({
                start: grad.start - grad.start_offset,
                stop: grad.end - grad.start_offset - grad.end_offset,
            });
            group.set_color_by_gradient(this._parse_color(grad.from), this._parse_color(grad.to));
        }
        if (height === null && width === null)
            this.scale(TEXT_MOB_SCALE_FACTOR);
        this.initial_height = this.height;
    }
    _close_glyph_contours() {
        closeGlyphContours(this);
    }
    get font_size() {
        return (this.height / this.initial_height / TEXT_MOB_SCALE_FACTOR) * 2.4 * (this._font_size / DEFAULT_FONT_SIZE);
    }
    set font_size(font_val) {
        if (font_val <= 0) {
            const error = new Error("font_size must be greater than 0.");
            error.name = "ValueError";
            throw error;
        }
        this.scale(font_val / this.font_size);
    }
    _text2svg(color) {
        const manimColor = new ManimColor(color ?? undefined);
        const colorHex = manimColor.to_hex();
        let markup = `<span foreground="${colorHex}">${this.text}</span>`;
        const outerAttrs = get_pango_attrs_markup(this.font, this.weight, this.slant);
        if (outerAttrs.length > 0)
            markup = `<span ${outerAttrs.join(" ")}>${markup}</span>`;
        return renderMarkupToSVGString(markup, {
            fontSize: (this._font_size / TEXT2SVG_ADJUSTMENT_FACTOR) * PANGO_POINT_TO_PX_FACTOR,
            lineSpacing: this.line_spacing / TEXT2SVG_ADJUSTMENT_FACTOR,
            color: colorHex,
        });
    }
    _count_real_chars(s) {
        let count = 0;
        let level = 0;
        const replaced = s.replace(/&[^;]+;/g, "x");
        for (const c of replaced) {
            if (c === "<")
                level += 1;
            if (c === ">" && level > 0)
                level -= 1;
            else if (c !== " " && c !== "\t" && level === 0)
                count += 1;
        }
        return count;
    }
    _extract_gradient_tags() {
        const regex = /<gradient\s+from="([^"]+)"\s+to="([^"]+)"(\s+offset="([^"]+)")?>([\s\S]+?)<\/gradient>/g;
        const gradientmap = [];
        let tag;
        while ((tag = regex.exec(this.original_text)) !== null) {
            const start = this._count_real_chars(this.original_text.slice(0, tag.index));
            const end = start + this._count_real_chars(tag[5]);
            const offsets = tag[4] ? tag[4].split(",") : ["0"];
            const start_offset = offsets[0] ? parseInt(offsets[0], 10) : 0;
            const end_offset = offsets.length === 2 && offsets[1] ? parseInt(offsets[1], 10) : 0;
            gradientmap.push({ start, end, from: tag[1], to: tag[2], start_offset, end_offset });
        }
        this.text = this.text.replace(/<gradient[^>]+>([\s\S]+?)<\/gradient>/g, "$1");
        return gradientmap;
    }
    _parse_color(col) {
        if (/^#[0-9a-f]{6}$/.test(col))
            return col;
        return new ManimColor(col).to_hex();
    }
    _extract_color_tags() {
        const regex = /<color\s+col="([^"]+)"(\s+offset="([^"]+)")?>([\s\S]+?)<\/color>/g;
        const colormap = [];
        let tag;
        while ((tag = regex.exec(this.original_text)) !== null) {
            const start = this._count_real_chars(this.original_text.slice(0, tag.index));
            const end = start + this._count_real_chars(tag[4]);
            const offsets = tag[3] ? tag[3].split(",") : ["0"];
            const start_offset = offsets[0] ? parseInt(offsets[0], 10) : 0;
            const end_offset = offsets.length === 2 && offsets[1] ? parseInt(offsets[1], 10) : 0;
            colormap.push({ start, end, color: tag[1], start_offset, end_offset });
        }
        this.text = this.text.replace(/<color[^>]+>([\s\S]+?)<\/color>/g, "$1");
        return colormap;
    }
    __repr__() {
        return `MarkupText(${JSON.stringify(this.original_text)})`;
    }
    toString() {
        return this.__repr__();
    }
}
export class Paragraph extends VGroup {
    line_spacing;
    alignment;
    consider_spaces_as_chars;
    lines_text;
    chars;
    lines;
    lines_initial_positions = [];
    constructor(...args) {
        // Last argument may be the options object (mirrors Python's **kwargs).
        let textParts = [];
        let options = {};
        if (args.length > 0 && typeof args[args.length - 1] === "object" && args[args.length - 1] !== null) {
            options = args[args.length - 1];
            textParts = args.slice(0, -1);
        }
        else {
            textParts = args;
        }
        const { line_spacing = -1, alignment = null, ...textOptions } = options;
        super();
        this.line_spacing = line_spacing;
        this.alignment = alignment;
        this.consider_spaces_as_chars = Boolean(textOptions.disable_ligatures ?? false);
        const lines_str = textParts.join("\n");
        this.lines_text = new Text(lines_str, { ...textOptions, line_spacing });
        const lines_str_list = lines_str.split("\n");
        this.chars = this._gen_chars(lines_str_list);
        this.lines = [[...this.chars], new Array(this.chars.submobjects.length).fill(this.alignment)];
        this.lines_initial_positions = this.lines[0].map((line) => line.get_center());
        this.add(...this.lines[0]);
        this.move_to([0, 0, 0]);
        if (this.alignment)
            this._set_all_lines_alignments(this.alignment);
    }
    _gen_chars(lines_str_list) {
        let char_index_counter = 0;
        const chars = new VGroup();
        for (let line_no = 0; line_no < lines_str_list.length; line_no += 1) {
            const line_str = lines_str_list[line_no];
            let char_count;
            if (this.consider_spaces_as_chars) {
                char_count = line_str.length;
            }
            else {
                char_count = 0;
                for (const char of line_str)
                    if (!/\s/.test(char))
                        char_count += 1;
            }
            chars.add(new VGroup());
            const lineGroup = chars.__getitem__(line_no);
            const slice = this.lines_text.chars.__getitem__({
                start: char_index_counter,
                stop: char_index_counter + char_count,
            });
            lineGroup.add(...slice.submobjects);
            char_index_counter += char_count;
            if (this.consider_spaces_as_chars)
                char_index_counter += 1;
        }
        return chars;
    }
    _set_all_lines_alignments(alignment) {
        for (let line_no = 0; line_no < this.lines[0].length; line_no += 1) {
            this._change_alignment_for_a_line(alignment, line_no);
        }
        return this;
    }
    _set_line_alignment(alignment, line_no) {
        this._change_alignment_for_a_line(alignment, line_no);
        return this;
    }
    _set_all_lines_to_initial_positions() {
        this.lines[1] = new Array(this.lines[0].length).fill(null);
        for (let line_no = 0; line_no < this.lines[0].length; line_no += 1) {
            const line = this.__getitem__(line_no);
            const initial = pointRows(this.lines_initial_positions[line_no] ?? [], this.dim)[0] ?? [];
            const center = pointRows(this.get_center(), this.dim)[0] ?? [0, 0, 0];
            line.move_to(center.map((value, index) => value + (initial[index] ?? 0)));
        }
        return this;
    }
    _set_line_to_initial_position(line_no) {
        this.lines[1][line_no] = null;
        const line = this.__getitem__(line_no);
        const initial = pointRows(this.lines_initial_positions[line_no] ?? [], this.dim)[0] ?? [];
        const center = pointRows(this.get_center(), this.dim)[0] ?? [0, 0, 0];
        line.move_to(center.map((value, index) => value + (initial[index] ?? 0)));
        return this;
    }
    _change_alignment_for_a_line(alignment, line_no) {
        this.lines[1][line_no] = alignment;
        const line = this.__getitem__(line_no);
        const center = line.get_center();
        if (alignment === "center") {
            line.move_to([this.get_center()[0], center[1], 0]);
        }
        else if (alignment === "right") {
            line.move_to([this.get_right()[0] - line.width / 2, center[1], 0]);
        }
        else if (alignment === "left") {
            line.move_to([this.get_left()[0] + line.width / 2, center[1], 0]);
        }
    }
}
/** Temporarily add a font file to the font search path (unsupported: PangoJS
 * uses a single bundled font, so this always raises). */
export function register_font(_fontFile) {
    throw new Error("TODO: register_font is not supported by the PangoJS port (single bundled font).");
}
