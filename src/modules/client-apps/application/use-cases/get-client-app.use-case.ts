import { Injectable } from '@nestjs/common';
import { loadClientApp } from '../client-app-lookup.js';
import {
  type ClientAppRecord,
  ClientAppRepository,
} from '../client-app.repository.js';

@Injectable()
export class GetClientAppUseCase {
  constructor(private readonly repository: ClientAppRepository) {}

  execute(id: string): Promise<ClientAppRecord> {
    return loadClientApp(this.repository, id);
  }
}
