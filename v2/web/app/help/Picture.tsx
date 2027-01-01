import privateDark from "./private-dark.webp";
import privateLight from "./private.webp";
import timesheetDark from "./timesheet-dark.webp";
import timesheetLight from "./timesheet.webp";

const PICTURES = { private: { light: privateLight, dark: privateDark }, timesheet: { light: timesheetLight, dark: timesheetDark } };

/** The app itself with invented people, in the reader's own light or dark. */
export function Picture({ name, alt }: { name: keyof typeof PICTURES; alt: string }) {
  const { light, dark } = PICTURES[name];
  return (
    <picture>
      <source media="(prefers-color-scheme: dark)" srcSet={dark.src} />
      <img className={name} src={light.src} width={light.width} height={light.height} alt={alt} loading="lazy" />
    </picture>
  );
}
