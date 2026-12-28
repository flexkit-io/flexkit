import { parseList } from '../../core/text-list';
import type { ListOptions } from '../../core/types';
import { Badge } from '../../ui/primitives/badge';

export function List({ options, value }: { options?: ListOptions; value: unknown }) {
  const items = parseList(value, options?.separator);

  if (items.length === 0) {
    return null;
  }

  return (
    <div className="fk:flex fk:flex-wrap fk:gap-1 fk:max-w-full fk:truncate">
      {items.map((item) => (
        <Badge
          className="fk:px-2.5 fk:py-0 fk:font-normal fk:text-[0.6875rem] fk:leading-4"
          key={item}
          variant="secondary"
        >
          {item}
        </Badge>
      ))}
    </div>
  );
}
