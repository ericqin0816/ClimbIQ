/** The outline of a drawn speed hold in metres: uneven soft lobes about 40 cm across. `lobes` 0 is round. */
export const holdOutline = (lobes = 1) => Array.from({ length: 36 }, (_, index) => {
  const angle = index / 36 * Math.PI * 2;
  const reach = .15 + lobes * (.044 * Math.cos(angle * 4 + .6) + .034 * Math.cos(angle * 3) + .026 * Math.cos(angle * 2 + .9));
  return [Math.cos(angle) * reach, Math.sin(angle) * reach] as const;
});
/** Every hold is the same shape, turned. */
export const holdTurn = (id: number) => id * 47 % 360;
