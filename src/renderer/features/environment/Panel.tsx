import { X } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef } from 'react';
import './environment.css';
export function Panel({
  title,
  close,
  wide,
  children,
}: {
  title: string;
  close: () => void;
  wide?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    return () => dialog.close?.();
  }, []);
  return (
    <dialog
      className="env-panel"
      data-wide={wide}
      ref={ref}
      aria-label={title}
      onCancel={close}
    >
      <header>
        <h2>{title}</h2>
        <button
          type="button"
          onClick={close}
          aria-label="关闭面板"
          title="关闭面板"
        >
          <X size={17} />
        </button>
      </header>
      {children}
    </dialog>
  );
}
