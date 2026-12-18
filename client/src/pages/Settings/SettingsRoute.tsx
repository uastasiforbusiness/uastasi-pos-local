import { useTrpcSettingsAdapters } from "./adapters";
import SettingsPage from "./index";

export default function SettingsRoute({
  sessionLabel,
  onExit,
}: {
  sessionLabel: string;
  onExit: () => void;
}) {
  const sections = useTrpcSettingsAdapters();
  return <SettingsPage sections={sections} sessionLabel={sessionLabel} onExit={onExit} />;
}
