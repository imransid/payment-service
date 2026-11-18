import { Injectable } from '@nestjs/common';
import { PrismaTransactions } from '../../../shared/infrastructure/prisma/prisma-transactions.js';
import {
  type ProviderSettingRecord,
  ProviderSettingsRepository,
} from '../application/provider-settings.repository.js';

@Injectable()
export class PrismaProviderSettingsRepository extends ProviderSettingsRepository {
  constructor(private readonly transactions: PrismaTransactions) {
    super();
  }

  list(): Promise<ProviderSettingRecord[]> {
    return this.transactions.db.providerSetting.findMany({
      orderBy: { provider: 'asc' },
    });
  }

  save(
    provider: string,
    isEnabled: boolean,
    reason: string | null,
  ): Promise<ProviderSettingRecord> {
    return this.transactions.db.providerSetting.upsert({
      where: { provider },
      create: { provider, isEnabled, reason },
      update: { isEnabled, reason },
    });
  }
}
