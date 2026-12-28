'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { countFitting, parseList } from '../../core/text-list';
import type { ListOptions } from '../../core/types';
import { cn } from '../../ui/lib/utils';
import { Badge } from '../../ui/primitives/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/primitives/tooltip';

const CHIP_CLASS = 'fk:px-2.5 fk:py-0 fk:font-normal fk:text-[0.6875rem] fk:leading-4';
const GAP_PX = 4;
/** Room kept for the "+12" chip. */
const MORE_PX = 40;

/** Rows have a fixed height: one line of chips, as many as fit, then how many more there are. */
export function List({ options, value }: { options?: ListOptions; value: unknown }): JSX.Element | null {
  const items = parseList(value, options?.separator);
  const key = items.join('\n');
  const rowRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState({ count: items.length, end: 0 });
  const [tooltipOpen, setTooltipOpen] = useState(false);

  useLayoutEffect(() => {
    const row = rowRef.current;

    if (!row) {
      return;
    }

    const measure = () => {
      const ends = Array.from(
        row.querySelectorAll<HTMLElement>('[data-list-item]'),
        (chip) => chip.offsetLeft + chip.offsetWidth
      );
      const count = countFitting(ends, row.clientWidth, MORE_PX);
      const end = ends[count - 1] ?? 0;

      setFit((current) => (current.count === count && current.end === end ? current : { count, end }));
    };

    measure();

    const observer = new ResizeObserver(measure);

    observer.observe(row);

    return () => {
      observer.disconnect();
    };
  }, [key]);

  if (items.length === 0) {
    return null;
  }

  const hidden = items.slice(fit.count);

  function handleTooltipOpenChange(open: boolean): void {
    // Only when something is cut: items left out, or a first item too long for the column.
    const cut = Array.from(rowRef.current?.querySelectorAll('[data-list-item] > span') ?? []).some(
      (text) => text.scrollWidth > text.clientWidth
    );

    setTooltipOpen(open && (hidden.length > 0 || cut));
  }

  return (
    <Tooltip onOpenChange={handleTooltipOpenChange} open={tooltipOpen}>
      <TooltipTrigger asChild>
        <div className="fk:relative fk:flex fk:w-full fk:min-w-0 fk:gap-1 fk:overflow-hidden" ref={rowRef}>
          {items.map((item, index) => (
            // Chips that don't fit stay in place, unseen, so they can be measured when the column grows.
            <Badge
              className={cn(CHIP_CLASS, index >= fit.count && 'fk:invisible')}
              data-list-item
              key={item}
              style={{ maxWidth: items.length > 1 ? `calc(100% - ${MORE_PX.toString()}px)` : '100%' }}
              variant="secondary"
            >
              <span className="fk:truncate">{item}</span>
            </Badge>
          ))}
          {hidden.length > 0 ? (
            <>
              <Badge
                aria-hidden
                className={cn(CHIP_CLASS, 'fk:absolute fk:top-0 fk:px-1.5 fk:text-muted-foreground')}
                data-list-more
                style={{ left: fit.end + GAP_PX }}
                variant="secondary"
              >
                +{hidden.length}
              </Badge>
              <span className="fk:sr-only">{hidden.join(', ')}</span>
            </>
          ) : null}
        </div>
      </TooltipTrigger>
      <TooltipContent className="fk:max-w-xs fk:wrap-break-word">{items.join(', ')}</TooltipContent>
    </Tooltip>
  );
}
