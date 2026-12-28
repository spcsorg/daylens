import { Icon } from "../ui/Icon";

export function TeamIcon({ name }: { name: string }) {
  const icon = /tax|finance/i.test(name) ? "doc" : /strategy/i.test(name) ? "globe" : /admin/i.test(name) ? "approvals" : /support/i.test(name) ? "briefcase" : "people";
  return <Icon name={icon} size={20} />;
}
