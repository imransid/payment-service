import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { SwaggerModule } from '@nestjs/swagger';

// Loads the Swagger plugin output written by generate-swagger-metadata.ts (that file explains why).
// The path is built at runtime because the file is generated before the tests and not committed.
type PluginMetadata = () => Promise<Record<string, unknown>>;

const metadataUrl = pathToFileURL(
  resolve('test/generated/swagger-metadata.ts'),
).href;
const { default: metadata } = (await import(metadataUrl)) as {
  default: PluginMetadata;
};
await SwaggerModule.loadPluginMetadata(metadata);
