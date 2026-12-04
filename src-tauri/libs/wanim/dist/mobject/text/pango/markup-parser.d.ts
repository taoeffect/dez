export declare const UNDERLINE_MAP: Record<string, string>;
export declare const WEIGHT_MAP: Record<string, number>;
export declare const SIZE_MAP: Record<string, number>;
export interface MarkupAttribute {
    start?: number;
    end?: number;
    foreground?: string;
    background?: string;
    font_family?: string;
    font_size?: number;
    font_style?: string;
    font_weight?: number;
    underline?: string;
    underline_color?: string;
    overline?: string;
    overline_color?: string;
    strikethrough?: boolean;
    strikethrough_color?: string;
    rise?: number;
    baseline_shift?: number | "superscript" | "subscript";
    font_scale?: string;
    letter_spacing?: number;
    lang?: string;
    scale?: number;
    _depth?: number;
}
export interface ParsedMarkup {
    text: string;
    attributes: MarkupAttribute[];
}
/** Parse Pango markup text into plain text plus the attribute ranges. */
export declare function parseMarkup(markup: string): ParsedMarkup;
export interface StyledRun {
    text: string;
    start: number;
    end: number;
    styles: Record<string, unknown>;
}
/** Build styled runs from text and attributes (merges overlapping ranges). */
export declare function buildStyledRuns(text: string, attributes: MarkupAttribute[]): StyledRun[];
