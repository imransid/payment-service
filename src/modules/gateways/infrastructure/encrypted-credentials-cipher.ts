import { Injectable } from '@nestjs/common';
import type { EncryptedValue } from '../../../shared/application/encrypted-value.js';
import { EncryptionService } from '../../../shared/infrastructure/crypto/encryption.service.js';
import { CredentialsCipher } from '../application/credentials-cipher.js';
import type { DecryptedCredentials } from '../application/payment-provider.port.js';

/** Credentials are stored as one encrypted JSON object, bound to "gateway-connection:<id>". */
@Injectable()
export class EncryptedCredentialsCipher extends CredentialsCipher {
  constructor(private readonly encryption: EncryptionService) {
    super();
  }

  encrypt(
    connectionId: string,
    credentials: DecryptedCredentials,
  ): EncryptedValue {
    return this.encryption.encrypt(
      JSON.stringify(credentials),
      aad(connectionId),
    );
  }

  decrypt(
    connectionId: string,
    encrypted: EncryptedValue,
  ): DecryptedCredentials {
    return JSON.parse(
      this.encryption.decrypt(encrypted, aad(connectionId)),
    ) as DecryptedCredentials;
  }
}

function aad(connectionId: string): string {
  return `gateway-connection:${connectionId}`;
}
