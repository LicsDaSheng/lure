import * as Switch from '@radix-ui/react-switch';
import { useId } from 'react';

export function SettingSwitch({
  label,
  description,
  ...control
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="settings-row">
      <div>
        <h3>
          <label htmlFor={id}>{label}</label>
        </h3>
        <p id={`${id}-description`}>{description}</p>
      </div>
      <Switch.Root id={id} aria-describedby={`${id}-description`} {...control}>
        <Switch.Thumb />
      </Switch.Root>
    </div>
  );
}
