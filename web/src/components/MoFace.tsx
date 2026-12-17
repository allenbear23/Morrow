/** Mo's drawing: small version up to 44px, full drawing above that. Syncs with both system preference and manual data-theme. */
const SMALL_LIMIT = 44;

export function MoFace({ size }: { size: number }) {
  const kind = size <= SMALL_LIMIT ? 'Mo-Small' : 'Mo';
  return (
    <span className="mo-face">
      <img className="mo-face-light" src={`/mo/${kind}-Light.svg`} width={size} height={size} alt="" />
      <img className="mo-face-dark" src={`/mo/${kind}-Dark.svg`} width={size} height={size} alt="" />
    </span>
  );
}
