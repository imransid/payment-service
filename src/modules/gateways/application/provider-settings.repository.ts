export interface ProviderSettingRecord {
  provider: string;
  isEnabled: boolean;
  reason: string | null;
  updatedAt: Date;
}

/**
 * The deployment-wide kill switch per gateway adapter. No row means enabled.
 * Switching a provider off stops NEW payments only; old payments keep using it.
 */
export abstract class ProviderSettingsRepository {
  abstract list(): Promise<ProviderSettingRecord[]>;
  abstract save(
    provider: string,
    isEnabled: boolean,
    reason: string | null,
  ): Promise<ProviderSettingRecord>;

  /** Names of the providers switched off right now. */
  async disabledProviders(): Promise<Set<string>> {
    const settings = await this.list();
    return new Set(settings.filter((s) => !s.isEnabled).map((s) => s.provider));
  }
}
