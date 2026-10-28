import { mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PluginMetadataGenerator } from '@nestjs/cli/lib/compiler/plugins/plugin-metadata-generator.js';
import { ReadonlyVisitor } from '@nestjs/swagger/plugin';

interface NestCliJson {
  compilerOptions?: {
    plugins?: Array<
      string | { name: string; options?: Record<string, unknown> }
    >;
  };
}

/**
 * Vitest compiles TypeScript itself, so the Swagger CLI plugin from nest-cli.json never runs in tests.
 * This Vitest globalSetup runs the same plugin, with the same options, once before the e2e tests,
 * and writes its output to test/generated/swagger-metadata.ts. load-swagger-metadata.ts loads it.
 * Result: the e2e tests see exactly the API docs that `nest build` produces.
 */
export default function generateSwaggerMetadata(): void {
  const nestCli = JSON.parse(
    readFileSync('nest-cli.json', 'utf8'),
  ) as NestCliJson;
  const plugin = nestCli.compilerOptions?.plugins?.find(
    (entry) => typeof entry === 'object' && entry.name === '@nestjs/swagger',
  );
  const options = typeof plugin === 'object' ? (plugin.options ?? {}) : {};

  const outputDir = resolve('test/generated');
  const sourceDir = resolve('src');
  mkdirSync(outputDir, { recursive: true });
  new PluginMetadataGenerator().generate({
    visitors: [
      new ReadonlyVisitor({
        ...options,
        pathToSource: outputDir,
        // Without these the plugin points type imports at dist/ (it expects compiled output).
        // The tests load source files, so both point at src/ and the paths stay as they are.
        rootDir: sourceDir,
        outDir: sourceDir,
      }),
    ],
    outputDir,
    filename: 'swagger-metadata.ts',
    tsconfigPath: 'tsconfig.build.json',
    printDiagnostics: false,
  });
}
