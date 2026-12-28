import { useId, useRef, useState } from 'react';
import type { ClipboardEvent, JSX, KeyboardEvent, Ref } from 'react';
import { X } from 'lucide-react';
import { commitItems, isListText, listFromValue, removeItem, typeItem, type ListState } from '../../core/text-list';
import type { FormFieldValue } from '../../graphql-client/types';
import { cn } from '../../ui/lib/utils';
import { Badge } from '../../ui/primitives/badge';
import { FormControl, FormDescription, FormField, FormLabel, FormMessage, FormItem } from '../../ui/primitives/form';
import type { FormFieldParams } from '../types';
import { DefaultValueSwitch } from './default-value-switch';

type ListInputProps = {
  'aria-describedby'?: string;
  'aria-invalid'?: boolean;
  disabled: boolean;
  id: string;
  inputRef: Ref<HTMLInputElement>;
  onBlur: () => void;
  onChange: (value: string) => void;
  placeholder: string;
  separator?: string;
  value: string;
};

function ListInput({
  disabled,
  id,
  inputRef,
  onBlur,
  onChange,
  placeholder,
  separator,
  value,
  ...aria
}: ListInputProps): JSX.Element {
  const [stored, setStored] = useState(() => listFromValue(value, separator));
  const input = useRef<HTMLInputElement | null>(null);
  let state = stored;

  // The form's value changed from outside: another scope, a reset, a refreshed record.
  if (stored.value !== value) {
    state = listFromValue(value, separator);
    setStored(state);
  }

  function update(next: ListState): void {
    setStored(next);

    if (next.value !== value) {
      onChange(next.value);
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    // Enter and Backspace belong to the input method while it composes a character.
    if (event.nativeEvent.isComposing) {
      return;
    }

    if (event.key === 'Enter') {
      event.preventDefault();
      update(commitItems(state));
    } else if (event.key === 'Backspace' && !event.repeat && state.draft === '' && state.items.length > 0) {
      event.preventDefault();
      update(removeItem(state, state.items[state.items.length - 1] ?? ''));
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>): void {
    const text = event.clipboardData.getData('text');

    if (!isListText(text, separator)) {
      return;
    }

    const { selectionEnd, selectionStart, value: draft } = event.currentTarget;

    event.preventDefault();
    update(
      commitItems(
        state,
        `${draft.slice(0, selectionStart ?? draft.length)}${text}${draft.slice(selectionEnd ?? draft.length)}`
      )
    );
  }

  return (
    <div
      aria-disabled={disabled || undefined}
      className={cn(
        'fk:flex fk:min-h-9 fk:w-full fk:flex-wrap fk:items-center fk:gap-1.5 fk:rounded-md fk:border fk:border-input fk:bg-background fk:px-2 fk:py-1.5 fk:shadow-xs fk:transition-[color,box-shadow] fk:dark:bg-input/30 fk:corner-squircle fk:mt-0.75',
        'fk:has-[input:focus-visible]:border-ring fk:has-[input:focus-visible]:ring-[3px] fk:has-[input:focus-visible]:ring-ring/50',
        aria['aria-invalid'] && 'fk:border-destructive fk:ring-destructive/20 fk:dark:ring-destructive/40',
        disabled ? 'fk:cursor-not-allowed fk:opacity-50' : 'fk:cursor-text'
      )}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          input.current?.focus();
        }
      }}
    >
      {state.items.map((item) => (
        <Badge className="fk:max-w-full fk:font-normal" key={item} variant="secondary">
          <span className="fk:truncate">{item}</span>
          {disabled ? null : (
            <button
              aria-label={`Remove ${item}`}
              className="fk:-mr-1 fk:cursor-pointer fk:rounded-full fk:p-0.5 fk:text-muted-foreground fk:outline-none fk:hover:text-foreground fk:focus-visible:ring-2 fk:focus-visible:ring-ring"
              onClick={() => {
                update(removeItem(state, item));
                input.current?.focus();
              }}
              type="button"
            >
              <X aria-hidden className="fk:size-3" />
            </button>
          )}
        </Badge>
      ))}
      <input
        {...aria}
        autoComplete="off"
        className="fk:min-w-24 fk:flex-1 fk:bg-transparent fk:px-1 fk:text-base fk:outline-none fk:placeholder:text-muted-foreground fk:disabled:cursor-not-allowed fk:md:text-sm"
        disabled={disabled}
        id={id}
        onBlur={() => {
          update(commitItems(state));
          onBlur();
        }}
        onChange={(event) => {
          update(typeItem(state, event.currentTarget.value));
        }}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        placeholder={state.items.length === 0 && !disabled ? placeholder : undefined}
        ref={(element) => {
          input.current = element;

          if (typeof inputRef === 'function') {
            inputRef(element);
          }
        }}
        type="text"
        value={state.draft}
      />
    </div>
  );
}

/** A list of short texts as chips, stored as one separated text (see `core/text-list.ts`). */
export function List({ control, fieldSchema, readOnly, setValue }: FormFieldParams<'list'>): JSX.Element {
  const { name, label, options } = fieldSchema;
  const id = useId();

  return (
    <FormField
      control={control}
      name={name}
      render={({ field }) => {
        const current = field.value as FormFieldValue | undefined;

        return (
          <FormItem>
            <FormLabel htmlFor={id}>{label}</FormLabel>
            {options?.comment ? <FormDescription>{options.comment}</FormDescription> : null}
            <FormControl>
              <ListInput
                disabled={readOnly || Boolean(current?.disabled)}
                id={id}
                inputRef={field.ref}
                onBlur={field.onBlur}
                onChange={(value) => {
                  setValue(name, { ...current, value });
                }}
                placeholder={options?.placeholder ?? 'Type and press Enter to add'}
                separator={options?.separator}
                value={typeof current?.value === 'string' ? current.value : ''}
              />
            </FormControl>
            <DefaultValueSwitch
              checked={current?.disabled ?? false}
              disabled={readOnly}
              onChange={(checked) => {
                setValue(name, { ...current, disabled: checked });
              }}
              scope={current?.scope}
            />
            <FormMessage />
          </FormItem>
        );
      }}
    />
  );
}
