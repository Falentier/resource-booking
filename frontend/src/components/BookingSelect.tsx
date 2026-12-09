import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import type { Resource } from '../api';
import { resourceName } from '../utils/bookingSchedule';

interface Option {
  value: string;
  label: string;
  disabled?: boolean;
}

interface Props {
  label: string;
  value: string;
  options: Option[];
  onChange: (value: string) => void;
}

export function BookingSelect({ label, value, options, onChange }: Props) {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState('');
  const enabled = options.filter((option) => !option.disabled);

  useEffect(() => {
    if (!open) return;
    menu.current?.focus();
    function dismiss(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open]);

  useEffect(() => {
    if (open && active) document.getElementById(`${id}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, id, open]);

  function show(last = false) {
    setActive((last ? enabled.at(-1)?.value : enabled.find((option) => option.value === value)?.value) ??
      enabled[0]?.value ?? '');
    setOpen(true);
  }

  function close(restoreFocus: boolean) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }

  function choose(option: Option) {
    if (option.disabled) return;
    if (option.value !== value) onChange(option.value);
    close(true);
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      const option = enabled.find((item) => item.value === active);
      if (option) choose(option);
      return;
    }
    const current = enabled.findIndex((option) => option.value === active);
    const next = {
      ArrowDown: Math.min(current + 1, enabled.length - 1),
      ArrowUp: Math.max(current - 1, 0),
      Home: 0,
      End: enabled.length - 1,
    }[event.key];
    if (next === undefined) {
      if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) return;
      const reordered = [...enabled.slice(current + 1), ...enabled.slice(0, current + 1)];
      const match = reordered.find((option) => option.label.toLowerCase().startsWith(event.key.toLowerCase()));
      if (match) {
        event.preventDefault();
        setActive(match.value);
      }
      return;
    }
    event.preventDefault();
    if (enabled[next]) setActive(enabled[next].value);
  }

  return (
    <div className="booking-select" ref={root} onBlur={(event) => {
      if (!event.currentTarget.contains(event.relatedTarget)) close(false);
    }}>
      <span className="booking-select-label" id={`${id}-label`}>{label}</span>
      <button type="button" className="booking-select-trigger" ref={trigger}
        aria-labelledby={`${id}-label ${id}-value`} aria-haspopup="listbox"
        aria-expanded={open} aria-controls={open ? `${id}-menu` : undefined}
        onClick={() => open ? close(true) : show()}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          show(event.key === 'ArrowUp');
        }}>
        <span id={`${id}-value`}>{options.find((option) => option.value === value)?.label ?? `Choose a ${label.toLowerCase()}`}</span>
        <svg aria-hidden="true" viewBox="0 0 16 16" width="16" height="16">
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      {open && <div className="booking-options" id={`${id}-menu`} role="listbox" ref={menu}
        aria-labelledby={`${id}-label`} aria-activedescendant={active ? `${id}-${active}` : undefined}
        tabIndex={-1} onKeyDown={navigate}>
        {options.map((option) => <div id={`${id}-${option.value}`} key={option.value}
          role="option" className="booking-option" aria-selected={option.value === value}
          aria-disabled={option.disabled || undefined} data-active={option.value === active}
          onPointerMove={() => { if (!option.disabled) setActive(option.value); }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => choose(option)}>
          {option.label}{option.value === value && <span aria-hidden="true">✓</span>}
        </div>)}
      </div>}
    </div>
  );
}

export function ResourceSelect({ value, resources, onChange }: {
  value: number; resources: Resource[]; onChange: (id: number) => void;
}) {
  return <BookingSelect label="Resource" value={String(value)}
    options={resources.map((item) => ({ value: String(item.id), label: resourceName(item, resources) }))}
    onChange={(next) => onChange(Number(next))} />;
}
