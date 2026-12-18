import { useState } from "react";

import type { SettingsSectionId } from "../navigation";

interface UseSettingsNavigationOptions {
  activeSection?: SettingsSectionId;
  defaultSection?: SettingsSectionId;
  onSectionChange?: (section: SettingsSectionId) => void;
}

export function useSettingsNavigation({
  activeSection,
  defaultSection = "business",
  onSectionChange,
}: UseSettingsNavigationOptions) {
  const [internalSection, setInternalSection] = useState<SettingsSectionId>(defaultSection);
  const selectedSection = activeSection ?? internalSection;

  function selectSection(section: SettingsSectionId) {
    if (activeSection === undefined) setInternalSection(section);
    onSectionChange?.(section);
  }

  return { selectedSection, selectSection };
}
