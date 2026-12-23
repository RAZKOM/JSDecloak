import { useEffect, useState } from 'react';

export function ShareButton({ text }: { text: string }) {
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), 2_000);
    return () => window.clearTimeout(timer);
  }, [note]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setNote('copied');
    } catch {
      setNote('copy blocked');
    }
  }

  return (
    <button type="button" className="btn" onClick={copy} title={text}>
      {note ?? 'share'}
    </button>
  );
}
