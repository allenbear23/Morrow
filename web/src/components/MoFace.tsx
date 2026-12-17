/** Mo's drawing: the small version up to 44px, the full drawing above that. Follows the colour scheme. */
const SMALL_LIMIT = 44;

export function MoFace({ size }: { size: number }) {
  const kind = size <= SMALL_LIMIT ? 'Mo-Small' : 'Mo';
  return (
    <picture className="mo-face">
      <source srcSet={`/mo/${kind}-Dark.svg`} media="(prefers-color-scheme: dark)" />
      <img src={`/mo/${kind}-Light.svg`} width={size} height={size} alt="" />
    </picture>
  );
}
