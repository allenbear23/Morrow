import { ICONS, type IconName } from './iconPaths';

export function Icon({ name, filled = false }: { name: IconName; filled?: boolean }) {
  const paths: { line: string; filled?: string } = ICONS[name];
  return (
    <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
      <path fill="currentColor" d={filled && paths.filled ? paths.filled : paths.line} />
    </svg>
  );
}
