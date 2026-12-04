import type { Font } from "opentype.js";
import { type FontMetrics } from "./font-loader.js";
import { type Decoration } from "./decorator.js";
export interface PangoRendererOptions {
    fontSize?: number;
    fontUrl?: string;
    /** Path to a local `.ttf`/`.otf` file (Node replacement for `fontUrl`). */
    fontPath?: string;
    /** Fallback chain of `.ttf`/`.otf` files; takes precedence over `fontPath`. */
    fontPaths?: (string | FontFaceSpec)[];
    color?: string;
    fontFamily?: string;
}
export interface RenderOptions {
    fontSize?: number;
    color?: string;
    /** Baseline-to-baseline distance (same user units as `fontSize`). */
    lineSpacing?: number;
}
export declare class PangoRenderer {
    fonts: Font[];
    metrics: FontMetrics | null;
    fontSize: number;
    fontUrl: string;
    fontPath: string | null;
    fontPaths: (string | FontFaceSpec)[] | null;
    defaultColor: string;
    defaultFontFamily: string;
    constructor(options?: PangoRendererOptions);
    /** Primary (first) font of the chain. */
    get font(): Font | null;
    /** Load a single font from a local file path (Node) or the default. */
    loadFont(fontPath?: string): Promise<Font>;
    /** Synchronous single-font load. */
    loadFontSync(fontPath?: string): Font;
    /** Synchronous fallback-chain load (defaults to the shipped fonts). */
    loadFontsSync(fontPaths?: (string | FontFaceSpec)[]): Font[];
    /** Async fallback-chain load (defaults to the shipped fonts). */
    loadFonts(fontPaths?: (string | FontFaceSpec)[]): Promise<Font[]>;
    /** Set the font from an already-parsed opentype Font. */
    setFont(font: Font): void;
    /** Parse a font from an ArrayBuffer and use it. */
    setFontFromBuffer(buffer: ArrayBuffer): void;
    /** Render Pango markup to an SVG string. */
    renderToSVGString(markup: string, options?: RenderOptions): string;
}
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
 * Set the font chain used by every subsequently created `Text` / `MarkupText`
 * / `Paragraph` (and the number mobjects built from them).
 *
 * This is the embedder-facing configuration: call it once at startup, before
 * the first text mobject is created.  Paths are URLs in the browser (must be
 * CORS-enabled, e.g. jsDelivr) and file paths in Node.  Dez patch: an entry is
 * a path or a face (FontFaceSpec).  A run of text tries the families that it
 * names (font_family) first, then each fallback family in the order of the
 * chain, and in a family the face with the nearest weight: the first face that
 * has a glyph for a character wins.
 *
 * `configure_fonts(null)` restores the environment default
 * (`resolveDefaultFontPaths()`).  Already-created text mobjects keep the
 * outlines they were built with.
 */
export declare function configure_fonts(fontPaths: readonly (string | FontFaceSpec)[] | null): void;
/** The active font chain: `configure_fonts` override or the environment default. */
export declare function getDefaultFontPaths(): string[];
/**
 * Download and parse the active font chain ahead of the first `Text`.
 *
 * Companion to {@link configure_fonts}: start it at app startup, after the
 * runtime libraries have loaded, and let the returned promise settle in the
 * background.  Paths are the same as the renderer will use, so a later text
 * mobject finds the parsed fonts in the loader's cache and does no I/O.  See
 * `preloadFonts` in font-loader.ts for the error semantics.
 */
export declare function preload_fonts(fontPaths?: readonly (string | FontFaceSpec)[]): Promise<Font[]>;
/** Shared renderer using the configured/default font chain. */
export declare function getDefaultPangoRenderer(): PangoRenderer;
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
/** Convenience synchronous markup-to-SVG renderer (Node replacement for
 * `js.pangoRenderMarkupSync` in the reference implementation). */
export declare function renderMarkupToSVGString(markup: string, options?: RenderOptions): string;
/** Async convenience wrapper (mirrors PangoJS' `renderMarkupToSVG`). */
export declare function renderMarkupToSVG(markup: string, options?: RenderOptions): Promise<string>;
export type { Decoration };
