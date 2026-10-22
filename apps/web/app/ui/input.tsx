import { useId, type ComponentProps, type ReactNode } from 'react';
import { cn } from './cn';

type FieldExtras = {
  /** Class names for the bordered wrapper (width, margin). `className` goes to the control itself. */
  wrapperClassName?: string;
  /** A slot for a character counter ("12/500"), read after the field by screen readers (aria-describedby). */
  counter?: ReactNode;
};

/** Name the field with an `aria-label`, `aria-labelledby` or a <label htmlFor>: there is no visible label here. */
export function Input({ className, wrapperClassName, counter, 'aria-describedby': describedBy, ...props }: Omit<ComponentProps<'input'>, 'size'> & FieldExtras) {
  const counterId = useId();
  return (
    <div data-slot="input" className={cn('px-field', wrapperClassName)}>
      <input
        type="text"
        autoComplete="off"
        enterKeyHint="send"
        {...props}
        aria-describedby={cn(describedBy, counter != null && counterId) || undefined}
        className={cn('text-base', className)}
      />
      {counter != null && (
        <span id={counterId} className="px-field-counter">
          {counter}
        </span>
      )}
    </div>
  );
}

/** The multi-line version for the chat composer: same contract as Input. */
export function Textarea({ className, wrapperClassName, counter, 'aria-describedby': describedBy, ...props }: ComponentProps<'textarea'> & FieldExtras) {
  const counterId = useId();
  return (
    <div data-slot="textarea" className={cn('px-field', wrapperClassName)}>
      <textarea
        autoComplete="off"
        enterKeyHint="send"
        {...props}
        aria-describedby={cn(describedBy, counter != null && counterId) || undefined}
        className={cn('text-base', className)}
      />
      {counter != null && (
        <span id={counterId} className="px-field-counter">
          {counter}
        </span>
      )}
    </div>
  );
}
