'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { cn } from '@/lib/utils';
import { Icon } from './icon';

export interface DropdownOption {
  value: string;
  label: string;
  /** 选项面板内的次要说明（弱色小字，第二行），便于对比着选 */
  hint?: string;
  /** 次要说明改为同行右对齐（适合「N 部」这类短计数） */
  hintInline?: boolean;
}

/**
 * 自定义下拉：替代原生 <select>——原生展开面板由操作系统渲染，
 * 与站点风格割裂、暗色模式下尤其突兀。面板为浮层卡片（surface-raised + 阴影 +
 * fade-in），选中项带勾号；支持点击外部 / Esc 关闭与 ↑ ↓ Enter 键盘导航。
 * 焦点始终留在触发按钮上（不做选项级焦点管理），键盘高亮用 active 下标模拟。
 */
export function Dropdown({
  value,
  onChange,
  options,
  ariaLabel,
  className,
  align = 'right',
  highlight = false,
  variant = 'input',
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  options: DropdownOption[];
  ariaLabel: string;
  className?: string;
  /** 面板对齐边：默认向右对齐（靠右的设置行）；auto 按视口剩余空间自动选边（筛选条） */
  align?: 'left' | 'right' | 'auto';
  /** 已选中非默认值时高亮，让生效中的筛选一眼可见 */
  highlight?: boolean;
  /** pill 用于筛选条的胶囊标签，input 为设置行的表单下拉 */
  variant?: 'input' | 'pill';
  /** 未激活时显示的简短标签（如「来源」），激活后显示具体选中值 */
  placeholder?: string;
}) {
  const [open, setOpen] = useState(false);
  const [panelSide, setPanelSide] = useState<'left' | 'right'>(align === 'left' ? 'left' : 'right');
  /** 键盘 / 悬停高亮项下标；-1 表示无高亮 */
  const [active, setActive] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value);
  const triggerLabel = highlight ? (selected?.label ?? value) : (placeholder ?? selected?.label ?? value);

  // 展开期间监听外部点击收起
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    if (align === 'auto' && rootRef.current) {
      const rect = rootRef.current.getBoundingClientRect();
      // 面板按内容宽度展开，靠右空间不足时翻到左侧，避免窄屏被视口裁切
      setPanelSide(rect.right + 240 > window.innerWidth - 16 ? 'right' : 'left');
    } else {
      setPanelSide(align === 'left' ? 'left' : 'right');
    }
    setActive(options.findIndex((o) => o.value === value));
    setOpen(true);
  };

  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!open) {
      // 收起时 Enter / Space / 方向键均可展开（原生 select 的习惯行为）
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        toggle();
      }
      return;
    }
    switch (e.key) {
      case 'Escape':
        e.preventDefault();
        setOpen(false);
        break;
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        const dir = e.key === 'ArrowDown' ? 1 : -1;
        setActive((i) => (Math.max(i, 0) + dir + options.length) % options.length);
        break;
      }
      case 'Enter': {
        e.preventDefault();
        const opt = options[active];
        if (opt) pick(opt.value);
        break;
      }
    }
  };

  return (
    <div ref={rootRef} className={cn('relative', className)}>
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        onClick={toggle}
        onKeyDown={onKeyDown}
        className={cn(
          variant === 'pill'
            ? 'inline-flex items-center justify-between gap-1.5 cursor-pointer text-left rounded-full border bg-chip/70 border-line px-2 sm:px-2.5 py-1 text-xs text-content hover:bg-hover transition-colors'
            : 'input flex items-center justify-between gap-1.5 cursor-pointer text-left',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:border-accent',
          open && 'border-accent',
          highlight && '!border-accent/60 !bg-accent/10 !text-accent'
        )}
      >
        <span className="truncate">{triggerLabel}</span>
        <Icon
          name="chevronDown"
          className={cn(
            variant === 'pill' ? 'w-3 h-3' : 'w-3.5 h-3.5',
            'shrink-0 text-faint transition-transform duration-200',
            open && 'rotate-180 text-accent',
            highlight && 'text-accent'
          )}
        />
      </button>
      {open && (
        <ul
          role="listbox"
          aria-label={ariaLabel}
          className={cn(
            'absolute top-full z-50 mt-1.5 w-max max-h-60 overflow-y-auto py-1',
            variant === 'pill' ? 'min-w-[10rem]' : 'min-w-full',
            panelSide === 'left' ? 'left-0' : 'right-0',
            // 窄屏限制宽度：按内容宽度 + nowrap 会把面板撑出手机视口
            'max-w-[calc(100vw-2rem)]',
            'rounded-xl border border-line bg-surface-raised shadow-xl animate-fade-in'
          )}
        >
          {options.map((o, i) => {
            const isSelected = o.value === value;
            return (
              <li key={o.value}>
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => pick(o.value)}
                  className={cn(
                    'flex w-full items-center gap-2 px-3 py-1.5 text-left transition-colors',
                    i === active && 'bg-hover'
                  )}
                >
                  {o.hintInline ? (
                    <span className="flex w-full min-w-0 items-center gap-3">
                      <span
                        className={cn(
                          'min-w-0 truncate whitespace-nowrap text-xs',
                          isSelected ? 'text-accent font-medium' : 'text-content'
                        )}
                      >
                        {o.label}
                      </span>
                      <span className="ml-auto shrink-0 text-[11px] text-faint">{o.hint}</span>
                    </span>
                  ) : (
                    <span className="min-w-0">
                      <span
                        className={cn(
                          'block whitespace-nowrap truncate text-xs',
                          isSelected ? 'text-accent font-medium' : 'text-content'
                        )}
                      >
                        {o.label}
                      </span>
                      {o.hint && (
                        <span className="block truncate whitespace-nowrap text-[11px] text-faint">{o.hint}</span>
                      )}
                    </span>
                  )}
                  {isSelected && !o.hintInline && <Icon name="check" className="ml-auto w-3.5 h-3.5 shrink-0 text-accent" />}
                  {isSelected && o.hintInline && <Icon name="check" className="w-3.5 h-3.5 shrink-0 text-accent" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
