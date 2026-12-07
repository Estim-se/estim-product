import { useLayoutEffect, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft } from 'lucide-react';

/** Desktop-only locator beside the quote drawer, pointing back to its reply. */
export function DraftOpenedPointer({ target }: { target: RefObject<HTMLDivElement | null> }) {
  const [top, setTop] = useState<number | null>(null);
  useLayoutEffect(() => {
    const position = () => {
      const rect = target.current?.getBoundingClientRect();
      setTop(rect ? Math.max(120, Math.min(rect.top + 32, window.innerHeight - 64)) : null);
    };
    position();
    window.addEventListener('resize', position);
    document.addEventListener('scroll', position, true);
    return () => {
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', position, true);
    };
  }, [target]);
  if (top === null) return null;
  return createPortal(<div className="ui-v2 v2-draft-locator" style={{ top }} role="status"><ArrowLeft aria-hidden="true" /><span>Svarsutkast öppnat</span></div>, document.body);
}