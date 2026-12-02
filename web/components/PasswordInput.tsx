import React, { useState } from "react";
import { Icon } from "../ui";
import { useI18n } from "../lib/i18n";

/**
 * Password field with a show/hide toggle.
 *
 * The button is `type="button"` so it never submits the surrounding form, and
 * `tabIndex={-1}` keeps keyboard focus on the field itself — the toggle is a
 * convenience, not a step in the form.
 *
 * Toggling only switches `type` between `password` and `text`; the value is
 * never copied anywhere, so nothing extra is left in the DOM.
 */
export default function PasswordInput({
  value,
  onChange,
  placeholder,
  autoComplete,
  required,
  disabled,
  id,
  name,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  autoComplete?: string;
  required?: boolean;
  disabled?: boolean;
  id?: string;
  name?: string;
}) {
  const { t } = useI18n();
  const [shown, setShown] = useState(false);
  const label = shown ? t("auth.hidePassword") : t("auth.showPassword");

  return (
    <div className="input-with-action">
      <input
        id={id}
        name={name}
        className="input"
        type={shown ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        required={required}
        disabled={disabled}
      />
      <button
        type="button"
        className="input-action"
        onClick={() => setShown((v) => !v)}
        aria-label={label}
        title={label}
        aria-pressed={shown}
        tabIndex={-1}
      >
        <Icon name={shown ? "eyeOff" : "eye"} size={16} />
      </button>
    </div>
  );
}
