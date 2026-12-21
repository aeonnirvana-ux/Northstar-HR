import { useLayoutEffect, useRef } from 'react';
import { Search } from 'lucide-react';
import { GlassButton, type GlassButtonProps } from './liquid-glass/glass-button';
import { GlassInput, type GlassInputProps } from './liquid-glass/glass-input';
import { GlassSelect, type GlassSelectOption } from './liquid-glass/glass-select';
import { GlassTabs, type GlassTabOption, type GlassTabsProps } from './liquid-glass/glass-tabs';

export function PrimaryButton({ className = '', ...props }: GlassButtonProps) {
  return (
    <GlassButton
      {...props}
      material="tinted"
      className={`bg-(--brand-accent) text-(color:--brand-ink) max-w-full whitespace-normal! leading-tight ${className}`}
    />
  );
}

type ModuleTabsProps<T extends string> = Omit<GlassTabsProps<T>, 'options'> & {
  options: (GlassTabOption<T> & { label: string; compact?: string })[];
};

// Keep a newly selected view visible on narrow screens, including after a form changes views.
export function ModuleTabs<T extends string>({ options, ...props }: ModuleTabsProps<T>) {
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const container = strip.current;
    const selected = container?.querySelector<HTMLElement>('[aria-checked="true"]');
    if (!container || !selected) return;
    const bounds = container.getBoundingClientRect();
    const item = selected.getBoundingClientRect();
    if (item.left < bounds.left) container.scrollLeft += item.left - bounds.left - 4;
    if (item.right > bounds.right) container.scrollLeft += item.right - bounds.right + 4;
  }, [props.value]);

  return (
    <div ref={strip} className="min-w-0 max-w-full overflow-x-auto py-1">
      <GlassTabs
        {...props}
        options={options.map(({ compact, ...option }) => compact ? {
          ...option,
          'aria-label': option.label,
          label: (
            <>
              <span className="sm:hidden">{compact}</span>
              <span className="hidden sm:inline">{option.label}</span>
            </>
          ),
        } : option)}
        className="align-middle max-sm:[&_[role=radio]]:px-2.5 max-sm:[&_[role=radio]]:text-xs max-sm:[&_svg]:hidden bg-slate-900/7! [&_[role=radio]]:text-slate-600 [&_[aria-checked=true]]:text-slate-950"
        highlightClassName="bg-white shadow-sm"
      />
    </div>
  );
}

export function FilterInput(props: GlassInputProps) {
  return (
    <GlassInput
      type="search"
      className="w-full focus-within:ring-2 focus-within:ring-blue-500"
      inputClassName="[&::-webkit-search-cancel-button]:hidden"
      clearLabel="Clear search"
      start={<Search aria-hidden />}
      {...props}
    />
  );
}

interface FilterSelectProps {
  label: string;
  allLabel: string;
  options: GlassSelectOption[];
  value: string;
  onChange: (value: string) => void;
}

export function FilterSelect({ label, allLabel, options, value, onChange }: FilterSelectProps) {
  return (
    <GlassSelect
      label={label}
      className="w-full! min-w-0 [&>:first-child]:sr-only [&_button>span]:truncate"
      options={[{ value: 'all', label: allLabel }, ...options]}
      value={value || 'all'}
      onValueChange={(next) => onChange(next === 'all' || next === null ? '' : next)}
    />
  );
}

// Company branding uses a six-digit hex colour. Choose the higher-contrast foreground.
export function brandStyle(accent: string) {
  const channels = [1, 3, 5].map((offset) => {
    const channel = parseInt(accent.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  const luminance = channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
  return { '--brand-accent': accent, '--brand-ink': luminance > 0.179 ? '#000' : '#fff' } as React.CSSProperties;
}
