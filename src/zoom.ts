// Whether the user has zoomed into x: the shown window [min, max] is narrower than the data's own
// extent [first, last]. uPlot sets x to exactly that extent on every reset (and on a double-click),
// so anything inside it came from a drag. A window wider than the data (uPlot pads a single point)
// is not a zoom.
export function xZoomed(min: number | null | undefined, max: number | null | undefined, first: number | undefined, last: number | undefined): boolean {
  if (min == null || max == null || first === undefined || last === undefined) return false;
  const eps = 1e-9 * (Math.abs(last - first) || 1);
  return min > first + eps || max < last - eps;
}
