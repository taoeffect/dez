import { describe, expect, it } from 'vitest';
import { replaceOnce } from './wanim-patches.js';

describe('replaceOnce', () => {
  it('replaces the one copy of the anchor, with no $ patterns', () => {
    expect(replaceOnce('a = 1;\nb = 2;\n', 'b = 2;', "b = '$&';", 'x.js')).toBe("a = 1;\nb = '$&';\n");
  });

  // A new version of Wanim that changed a patched text must stop the
  // vendoring, not ship the file with no fix or with the fix in two places.
  it('throws when the anchor is not in the file, or is there twice', () => {
    expect(() => replaceOnce('a = 1;\n', 'b = 2;', 'b = 3;', 'x.js')).toThrow(/x\.js of Wanim has no copy/);
    expect(() => replaceOnce('b = 2;\nb = 2;\n', 'b = 2;', 'b = 3;', 'x.js')).toThrow(/more than one copy/);
  });
});
