// opentype.js 2 ships no type declarations, and @types/opentype.js describes
// 1.x. This covers only what the Bluesky stats card uses
// (lib/services/bluesky/statsCardImage.ts).
declare module 'opentype.js' {
  export interface RenderOptions {
    kerning?: boolean
    // Extra space after each glyph, in ems.
    letterSpacing?: number
  }

  export interface Path {
    toPathData(options?: number | { decimalPlaces?: number }): string
  }

  export interface Font {
    hasChar(character: string): boolean
    getPath(
      text: string,
      x: number,
      y: number,
      fontSize: number,
      options?: RenderOptions
    ): Path
    getAdvanceWidth(
      text: string,
      fontSize: number,
      options?: RenderOptions
    ): number
  }

  export function parse(buffer: ArrayBuffer): Font
}
