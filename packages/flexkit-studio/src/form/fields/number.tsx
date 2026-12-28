import { useId } from 'react';
import type { JSX } from 'react';
import type { FormFieldValue } from '../../graphql-client/types';
import { FormControl, FormDescription, FormField, FormLabel, FormMessage, FormItem } from '../../ui/primitives/form';
import { Input } from '../../ui/primitives/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '../../ui/primitives/input-group';
import type { FormFieldParams } from '../types';
import { DefaultValueSwitch } from './default-value-switch';

export function Number({ control, fieldSchema, readOnly, setValue }: FormFieldParams<'number'>): JSX.Element {
  const { name, label, options, dataType } = fieldSchema;
  const id = useId();
  const unit = options?.unit?.trim();

  function handleInput(
    event: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>,
    previousValue: FormFieldValue | undefined
  ): void {
    const rawValue = event.currentTarget.value;
    let parsedValue: number | '';

    // Handle empty input
    if (rawValue === '') {
      parsedValue = '';
    } else {
      // Parse as float or integer based on dataType
      parsedValue = dataType === 'float' ? parseFloat(rawValue) : parseInt(rawValue, 10);

      // If parsing results in NaN, use empty string
      if (isNaN(parsedValue)) {
        parsedValue = '';
      }
    }

    setValue(name, {
      ...previousValue,
      value: parsedValue,
    });
  }

  function handleCheckbox(checked: boolean, value: FormFieldValue | undefined): void {
    setValue(name, {
      ...value,
      disabled: checked,
    });
  }

  function inputProps(field: { value?: FormFieldValue }) {
    return {
      ...field,
      disabled: readOnly || field.value?.disabled,
      id,
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
        handleInput(event, field.value);
      },
      step: dataType === 'float' ? 'any' : '1',
      type: 'number',
      value: (field.value?.value as string | number | undefined) ?? '',
    };
  }

  return (
    <FormField
      control={control}
      name={name}
      render={({ field }: { field: { value?: FormFieldValue } }) => (
        <FormItem>
          <FormLabel htmlFor={id}>
            {label}
            {unit ? <span className="fk:sr-only"> ({unit})</span> : null}
          </FormLabel>
          {options?.comment ? <FormDescription>{options.comment}</FormDescription> : null}
          {unit ? (
            <InputGroup
              // FormControl replaces the input's data-slot, which the group's own focus ring looks for.
              className="fk:mt-0.75 fk:has-[input:focus-visible]:border-ring fk:has-[input:focus-visible]:ring-[3px] fk:has-[input:focus-visible]:ring-ring/50"
              data-disabled={inputProps(field).disabled}
            >
              <FormControl>
                <InputGroupInput {...inputProps(field)} />
              </FormControl>
              <InputGroupAddon align="inline-end" aria-hidden>
                {unit}
              </InputGroupAddon>
            </InputGroup>
          ) : (
            <FormControl>
              <Input className="fk:w-full fk:mt-0.75" {...inputProps(field)} />
            </FormControl>
          )}
          <DefaultValueSwitch
            checked={field.value?.disabled ?? false}
            disabled={readOnly}
            onChange={(checked) => {
              handleCheckbox(checked, field.value);
            }}
            scope={field.value?.scope}
          />
          <FormMessage />
        </FormItem>
      )}
    />
  );
}
