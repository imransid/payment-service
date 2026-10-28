import { Injectable } from '@nestjs/common';
import {
  ClientAppRepository,
  type ClientAppSummary,
} from '../client-app.repository.js';

@Injectable()
export class ListClientAppsUseCase {
  constructor(private readonly repository: ClientAppRepository) {}

  execute(page: {
    limit: number;
    offset: number;
  }): Promise<{ items: ClientAppSummary[]; total: number }> {
    return this.repository.list(page);
  }
}
