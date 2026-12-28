import type { JSX } from 'react';
import { CheckIcon, ChevronDownIcon, SearchIcon } from 'lucide-react';
import { useMemo, useState } from 'react';
import { cn } from '../../ui/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '../../ui/primitives/dropdown-menu';
import { findModelGroup, getModelShortName, groupModels, type ModelGroup } from './model-groups';
import { findModelByKey, getModelKey } from './model-selection';
import type { AutomationModel } from './types';

/** With this many models or fewer in one group, the list needs no search. */
const SEARCH_FROM = 8;
const CLOUD_HEADING = 'Cloud';
const LOCAL_HEADING = 'This computer';

/** A model matches when its name and its group's hold every word typed. */
function matchesSearch(model: AutomationModel, group: ModelGroup | null, search: string): boolean {
  const text = `${group?.label ?? ''} ${model.name} ${getModelShortName(model)}`.toLowerCase();

  return search
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((word) => text.includes(word));
}

/**
 * Picks a model in two steps. The menu lists who makes or runs the models:
 * the labs under "Cloud", the local agents under "This computer". Pointing at
 * one opens its models beside it. Typing in the search box lists the matching
 * models of every group instead. A list with one group shows its models
 * straight away.
 */
export function ModelPicker({
  align = 'start',
  className,
  models,
  onValueChange,
  placeholder = 'Model',
  value,
}: {
  align?: 'start' | 'center' | 'end';
  /** Styles the button that opens the picker. */
  className?: string;
  models: AutomationModel[];
  onValueChange: (_modelKey: string) => void;
  placeholder?: string;
  /** The selected model's key (`getModelKey`). */
  value: string | null;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const { auto, groups } = useMemo(() => groupModels(models), [models]);
  const selected = findModelByKey(models, value);
  const selectedGroup = findModelGroup(groups, value);
  const query = search.trim();
  const flat = groups.length <= 1;
  const showSearch = !flat || models.length > SEARCH_FROM;
  const cloud = groups.filter((group) => !group.local);
  const local = groups.filter((group) => group.local);

  function modelItem(model: AutomationModel, group: ModelGroup | null): JSX.Element {
    const key = getModelKey(model);

    return (
      <DropdownMenuItem
        key={key}
        onSelect={() => {
          onValueChange(key);
        }}
      >
        <span className="fk:min-w-0 fk:flex-1 fk:truncate">{group ? getModelShortName(model) : model.name}</span>
        {key === value ? <CheckIcon className="fk:size-4" /> : null}
      </DropdownMenuItem>
    );
  }

  /** One group as a row that opens its models beside it. */
  function groupItem(group: ModelGroup): JSX.Element {
    return (
      <DropdownMenuSub key={group.key}>
        <DropdownMenuSubTrigger>
          <span className="fk:min-w-0 fk:flex-1 fk:truncate">{group.label}</span>
          {group === selectedGroup && selected ? (
            <span className="fk:max-w-32 fk:truncate fk:text-xs fk:text-muted-foreground">
              {getModelShortName(selected)}
            </span>
          ) : null}
        </DropdownMenuSubTrigger>
        <DropdownMenuSubContent className="fk:max-h-80 fk:min-w-48 fk:overflow-y-auto">
          {group.models.map((model) => modelItem(model, group))}
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    );
  }

  let list: JSX.Element;

  if (query) {
    // Every matching model, under its group's name.
    const found = groups
      .map((group) => ({ group, models: group.models.filter((model) => matchesSearch(model, group, query)) }))
      .filter((result) => result.models.length > 0);
    const autoFound = auto && matchesSearch(auto, null, query) ? auto : null;

    list =
      found.length === 0 && !autoFound ? (
        <p className="fk:px-2 fk:py-6 fk:text-center fk:text-sm fk:text-muted-foreground">No model found.</p>
      ) : (
        <>
          {autoFound ? modelItem(autoFound, null) : null}
          {found.map((result) => (
            <DropdownMenuGroup key={result.group.key}>
              <DropdownMenuLabel className="fk:text-xs fk:font-medium fk:text-muted-foreground">
                {result.group.local ? `${result.group.label} · ${LOCAL_HEADING}` : result.group.label}
              </DropdownMenuLabel>
              {result.models.map((model) => modelItem(model, result.group))}
            </DropdownMenuGroup>
          ))}
        </>
      );
  } else if (flat) {
    list = (
      <>
        {auto ? modelItem(auto, null) : null}
        {groups[0]?.models.map((model) => modelItem(model, groups[0] ?? null))}
      </>
    );
  } else {
    list = (
      <>
        {auto || cloud.length > 0 ? (
          <DropdownMenuGroup>
            <DropdownMenuLabel className="fk:text-xs fk:font-medium fk:text-muted-foreground">
              {CLOUD_HEADING}
            </DropdownMenuLabel>
            {auto ? modelItem(auto, null) : null}
            {cloud.map(groupItem)}
          </DropdownMenuGroup>
        ) : null}
        {local.length > 0 ? (
          <>
            {auto || cloud.length > 0 ? <DropdownMenuSeparator /> : null}
            <DropdownMenuGroup>
              <DropdownMenuLabel className="fk:text-xs fk:font-medium fk:text-muted-foreground">
                {LOCAL_HEADING}
              </DropdownMenuLabel>
              {local.map(groupItem)}
            </DropdownMenuGroup>
          </>
        ) : null}
      </>
    );
  }

  return (
    <DropdownMenu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);

        if (next) {
          setSearch('');
        }
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          aria-label="Model"
          className={cn(
            // As wide as the model's name: the closed picker shows it in full.
            'fk:flex fk:h-9 fk:w-fit fk:shrink-0 fk:items-center fk:justify-between fk:gap-2 fk:rounded-md fk:px-3 fk:text-sm fk:whitespace-nowrap fk:outline-none fk:corner-squircle',
            'fk:focus-visible:ring-[3px] fk:focus-visible:ring-ring/50 fk:disabled:cursor-not-allowed fk:disabled:opacity-50',
            className
          )}
          type="button"
        >
          <span>{selected ? selected.name : (value ?? placeholder)}</span>
          <ChevronDownIcon className="fk:size-4 fk:shrink-0 fk:opacity-50" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={align} className="fk:w-64 fk:p-0">
        {showSearch ? (
          <div className="fk:flex fk:h-9 fk:items-center fk:gap-2 fk:border-b fk:px-3">
            <SearchIcon className="fk:size-4 fk:shrink-0 fk:opacity-50" />
            <input
              aria-label="Search models"
              autoFocus
              className="fk:h-9 fk:w-full fk:bg-transparent fk:text-sm fk:outline-hidden fk:placeholder:text-muted-foreground"
              placeholder="Search models"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
              onKeyDown={(event) => {
                // The menu's own type-to-find would take the letters; the arrows and Escape still reach it.
                if (!['ArrowDown', 'ArrowUp', 'Escape', 'Enter', 'Tab'].includes(event.key)) {
                  event.stopPropagation();
                }
              }}
            />
          </div>
        ) : null}
        <div className="fk:max-h-80 fk:overflow-y-auto fk:p-1">{list}</div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
