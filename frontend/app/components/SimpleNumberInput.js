'use client';

import { useEffect } from 'react';

// Makes every number input behave like a simple text box:
// - the mouse wheel never changes the value
// - one click selects the whole number, so typing replaces it (no need to click again)
// - spinner arrows stay hidden (see globals.css)
export default function SimpleNumberInput() {
  useEffect(() => {
    const isNumberInput = (el) => el && el.tagName === 'INPUT' && el.type === 'number';

    const onWheel = (e) => {
      if (isNumberInput(e.target) && document.activeElement === e.target) e.preventDefault();
    };

    let justFocused = null;
    const onFocus = (e) => {
      if (!isNumberInput(e.target)) return;
      justFocused = e.target;
      e.target.select();
    };

    // Keep the select-all when the click ends, so one click is enough to retype.
    const onMouseUp = (e) => {
      if (justFocused && e.target === justFocused) e.preventDefault();
      justFocused = null;
    };

    const onKeyDown = (e) => {
      if (!isNumberInput(e.target)) return;
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') e.preventDefault();
    };

    document.addEventListener('wheel', onWheel, { passive: false, capture: true });
    document.addEventListener('focusin', onFocus, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('mouseup', onMouseUp, true);
    return () => {
      document.removeEventListener('wheel', onWheel, { capture: true });
      document.removeEventListener('focusin', onFocus, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('mouseup', onMouseUp, true);
    };
  }, []);

  return null;
}
