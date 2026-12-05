/** Whether the lists `a` and `b` hold the same items in the same order, as
 *  `same` compares two items. It stops at the first difference. */
export function sameItems<Item>(a: readonly Item[], b: readonly Item[], same: (a: Item, b: Item) => boolean): boolean {
  return a === b || (a.length === b.length && a.every((item, index) => same(item, b[index])))
}
