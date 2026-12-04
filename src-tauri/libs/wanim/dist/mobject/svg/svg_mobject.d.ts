import { type NDArray } from "numpy-ts";
import { RendererType } from "../../constants.js";
import type { ParsableManimColor } from "../../utils/color/core.js";
import { VMobject, VGroup, type VMobjectOptions } from "../types/vectorized_mobject.js";
import { Circle } from "../geometry/arc.js";
import { Line } from "../geometry/line.js";
import { Polygon, Rectangle } from "../geometry/polygram.js";
export declare const SVG_HASH_TO_MOB_MAP: Map<number, SVGMobject>;
/**
 * Close the open subpaths of a path mobject in place, mirroring
 * `Text._close_glyph_contours` for a single glyph.  The fast path writes the
 * result into one flat number list straight from the C-contiguous backing
 * store; the fallback materialises rows through `pointRows`.
 */
export declare function close_path_contours(vm: VMobject): void;
export declare function _convert_point_to_3d(x: number, y: number): NDArray;
export interface SVGMobjectOptions extends VMobjectOptions {
    file_name?: string | null;
    should_center?: boolean;
    height?: number | null;
    width?: number | null;
    /** Combined fill+stroke opacity override (mirrors the Python parameter). */
    opacity?: number | null;
    svg_default?: Record<string, unknown> | null;
    path_string_config?: Record<string, unknown> | null;
    use_svg_cache?: boolean;
    /** SVG content as a string (bypasses file I/O). */
    svg_string?: string | null;
    /** Split the parsed SVG by `<g id="...">` groups (used by MathTex). */
    split_by_id?: boolean;
    /** Close every path's open subpaths as it is parsed (used by Text /
     *  MarkupText, whose glyph contours are closed before scaling).  The closed
     *  geometry is cached per `d`, so a live readout rebuild does not redo it. */
    close_path_contours?: boolean;
}
/**
 * Local structural stand-in for an `svgelements` element (the third-party
 * SVG parsing library used by the Python implementation, which is not
 * ported). The `kind` mirrors the svgelements class (`SVG`/`Group`/`Use`
 * containers and `Path`/`SimpleLine`/`Rect`/`Circle`/`Ellipse`/`Polygon`/
 * `Polyline`/`Text` shapes); `id` mirrors `element.values["id"]`; the
 * remaining fields mirror the shape attributes and style/transform info
 * read by the conversion methods below.
 */
export interface SVGElementData {
    kind: string;
    id?: unknown;
    children?: SVGElementData[];
    /** Path element: the raw `d` attribute (cache key for parsed geometry). */
    path_d?: string;
    /** Path element: pre-parsed segments (arcs already approximated). */
    segments?: SVGPathSegment[];
    /** Line element endpoints. */
    x1?: number;
    y1?: number;
    x2?: number;
    y2?: number;
    /** Rect element geometry. */
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    rx?: number;
    ry?: number;
    /** Circle/Ellipse element center and radii. */
    cx?: number;
    cy?: number;
    /** Polygon/Polyline vertices as [x, y] pairs. */
    points?: Array<[number, number] | readonly [number, number]>;
    /** Style info (mirrors shape.stroke_width / stroke.hexrgb /
     * stroke.opacity / fill.hexrgb / fill.opacity). */
    stroke_width?: number | null;
    stroke_color?: ParsableManimColor | null;
    stroke_opacity?: number | null;
    fill_color?: ParsableManimColor | null;
    fill_opacity?: number | null;
    /** Transform matrix (mirrors Transformable) and its `.apply` flag. */
    transform?: SVGMatrixData | null;
    apply_transform?: boolean;
}
/** Mirrors an `svgelements` transformation matrix (a/b/c/d/e/f). */
export interface SVGMatrixData {
    a: number;
    b: number;
    c: number;
    d: number;
    e: number;
    f: number;
}
export interface SVGXmlElement {
    tag: string;
    attrib: Record<string, string>;
    children: SVGXmlElement[];
}
export interface SVGXmlTree {
    getroot(): SVGXmlElement;
}
export declare function createSVGXmlElement(tag: string, attrib?: Record<string, string>): SVGXmlElement;
export declare function subSVGXmlElement(parent: SVGXmlElement, tag: string, attrib?: Record<string, string>): SVGXmlElement;
export declare class SVGMobject extends VMobject {
    file_name: string | null;
    should_center: boolean;
    svg_height: number | null;
    svg_width: number | null;
    svg_default: Record<string, unknown>;
    path_string_config: Record<string, unknown>;
    id_to_vgroup_dict: Map<string, VGroup>;
    _svg_string: string | null;
    _split_by_id: boolean;
    _close_path_contours: boolean;
    _id_to_vgroup: Map<string, VGroup>;
    _all_vgroups: VGroup[];
    _vgroup_stack: VGroup[];
    _root_vgroup: VGroup;
    constructor(options?: SVGMobjectOptions);
    get hash_seed(): [string, Record<string, unknown>, Record<string, unknown>, string | null, RendererType, string | null];
    generate_config_style_dict(): Record<string, string>;
    init_svg_mobject(use_svg_cache: boolean): this;
    get_file_path(): string;
    modify_xml_tree(element_tree: SVGXmlTree): SVGXmlTree;
    generate_mobject(): this;
    /** Parse an SVG string into submobjects (Node equivalent of svgelements). */
    _generate_from_svg_string(svgString: string): this;
    _walk_svg_node(node: SvgXmlNode, inheritedAttrs: Record<string, string>, parentTransform: AffineMatrix, allMobjects: VMobject[], idDepth: number, isRootSvg?: boolean): void;
    /** Dez patch: the glyphs of a <text> node. */
    _mobs_from_svg_text(node: SvgXmlNode, attrs: Record<string, string>, transform: AffineMatrix): (VMobject | null)[];
    _mob_from_svg_node(tag: string, attrs: Record<string, string>, transform: AffineMatrix): VMobject | null;
    get_mobjects_from(svg: SVGElementData): [VMobject[], Map<string, VGroup>];
    get_mob_from_shape_element(shape: SVGElementData): VMobject | null;
    static handle_transform(mob: VMobject, matrix: SVGMatrixData): VMobject;
    static apply_style_to_mobject(mob: VMobject, shape: SVGElementData): VMobject;
    path_to_mobject(path: SVGElementData, bakeStyle?: boolean): VMobjectFromSVGPath;
    static line_to_mobject(line: SVGElementData): Line;
    static rect_to_mobject(rect: SVGElementData): Rectangle;
    static ellipse_to_mobject(ellipse: SVGElementData): Circle;
    static polygon_to_mobject(polygon: SVGElementData): Polygon;
    polyline_to_mobject(polyline: SVGElementData): VMobject;
    static text_to_mobject(_text: SVGElementData): VMobject | null;
    move_into_position(): this;
}
export declare function get_svg_hash_seed(mob: SVGMobject): unknown[];
export declare function svg_hash_value(mob: SVGMobject): number;
export type SVGSegmentKind = "Move" | "Line" | "QuadraticBezier" | "CubicBezier" | "Close";
export interface SVGPathSegment {
    kind: SVGSegmentKind;
    end?: [number, number];
    control?: [number, number];
    control1?: [number, number];
    control2?: [number, number];
}
/**
 * Parses SVG path data (the ``d`` attribute content, or equivalently the
 * string form accepted by ``svgelements.Path`` in the Python implementation)
 * into pre-parsed segments.
 *
 * Supports ``M/m L/l H/h V/v C/c S/s Q/q T/t Z/z``. Arc commands (``A/a``)
 * are not supported — the Python implementation converts arcs to quads via
 * ``svgelements`` (``approximate_arcs_with_quads``), which is not ported.
 */
export declare function parse_svg_path_data(d: string): SVGPathSegment[];
export interface VMobjectFromSVGPathOptions extends VMobjectOptions {
    long_lines?: boolean;
    should_subdivide_sharp_curves?: boolean;
    should_remove_null_curves?: boolean;
}
export declare class VMobjectFromSVGPath extends VMobject {
    path_obj: SVGPathSegment[];
    long_lines: boolean;
    should_subdivide_sharp_curves: boolean;
    should_remove_null_curves: boolean;
    constructor(path_obj: SVGPathSegment[] | string, options?: VMobjectFromSVGPathOptions);
    generate_points(): this;
    init_points(): this;
    handle_commands(): this;
}
/** A parsed XML element (attribute values are entity-decoded). */
export interface SvgXmlNode {
    tag: string;
    attrib: Record<string, string>;
    children: SvgXmlNode[];
    /** Dez patch: the characters of a <text> node. */
    text?: string;
}
/** 2D affine transform in SVG's a/b/c/d/e/f representation. */
export interface AffineMatrix {
    a: number;
    b: number;
    c: number;
    d: number;
    e: number;
    f: number;
}
export declare const IDENTITY_AFFINE: AffineMatrix;
/** Parse an SVG/XML string into a lightweight element tree. */
export declare function parse_svg_xml(xml: string): SvgXmlNode;
export declare function multiply_affine(first: AffineMatrix, second: AffineMatrix): AffineMatrix;
/** ViewBox attribute of an SVG element (`min-x min-y width height`). */
export interface SvgViewBox {
    x: number;
    y: number;
    width: number;
    height: number;
}
export declare function parse_svg_viewbox(value: string | undefined): SvgViewBox | null;
/**
 * Viewport transform of a nested `<svg>` element: maps its `viewBox`
 * coordinate system into the `x`/`y`/`width`/`height` viewport, mirroring the
 * SVG `preserveAspectRatio` semantics (default `xMidYMid meet`).
 */
export declare function svg_viewport_transform(attrs: Record<string, string>): AffineMatrix;
/** Parse an SVG `transform` attribute into a single affine matrix. */
export declare function parse_svg_transform(transform: string | undefined): AffineMatrix;
