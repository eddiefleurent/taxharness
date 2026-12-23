import type { ButtonHTMLAttributes, FieldsetHTMLAttributes, HTMLAttributes, ReactNode, Ref } from "react";

type ButtonVariant = "primary" | "secondary" | "outline" | "ghost" | "danger";

export function Button({
  variant = "secondary",
  size = "md",
  block = false,
  className = "",
  type = "button",
  ref,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  block?: boolean;
  ref?: Ref<HTMLButtonElement>;
}) {
  const classes = ["btn", `btn-${variant}`, size === "sm" ? "btn-sm" : size === "lg" ? "btn-lg" : "", block ? "btn-block" : "", className]
    .filter(Boolean)
    .join(" ");
  return <button ref={ref} type={type} className={classes} {...props} />;
}

type BadgeTone = "neutral" | "accent" | "success" | "warning" | "danger";

export function Badge({
  tone = "neutral",
  className = "",
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone; children: ReactNode }) {
  return (
    <span className={["badge", `badge-${tone}`, className].filter(Boolean).join(" ")} {...props}>
      {children}
    </span>
  );
}

export interface FieldGroupProps extends FieldsetHTMLAttributes<HTMLFieldSetElement> {
  legend: ReactNode;
  legendHidden?: boolean;
}

export function FieldGroup({ legend, legendHidden = false, className = "", children, ...props }: FieldGroupProps) {
  return (
    <fieldset className={["field-group", className].filter(Boolean).join(" ")} {...props}>
      <legend className={legendHidden ? "visually-hidden" : "field-group-legend"}>{legend}</legend>
      {children}
    </fieldset>
  );
}
