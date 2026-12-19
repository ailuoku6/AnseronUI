import { resolve, dirname, join } from 'node:path';
import { API, type Project } from 'typescript/unstable/sync';
import { createVirtualFileSystem } from 'typescript/unstable/fs';
import type { SourceFile } from 'typescript/unstable/ast';

export interface CompileOptions {
  baseUrl?: string;
  paths?: Record<string, string[]>;
  noLib?: boolean;
  noResolve?: boolean;
  strict?: boolean;
  module?: string;
  moduleResolution?: string;
  jsx?: string;
  jsxImportSource?: string;
  extends?: string;
}
let nextConfig = 0;

/** Owns a TS7 Go API process and snapshot. Call dispose after the batch. */
export class CompileProgram {
  private readonly api: API;
  private readonly snapshot: ReturnType<API['updateSnapshot']>;
  readonly project: Project;
  constructor(files: string[], options: CompileOptions = {}, sources: Record<string, string> = {}) {
    if (!files.length) throw new Error('TSX compilation requires at least one root file');
    const roots = files.map(file => resolve(file));
    const config = join(dirname(roots[0]), '__anseronui_ts7_' + nextConfig++ + '.json');
    const virtual = Object.fromEntries(Object.entries(sources).map(([file, source]) => [resolve(file), source]));
    const { baseUrl = process.cwd(), paths, extends: parent, ...settings } = options;
    const aliases = paths && Object.fromEntries(Object.entries(paths).map(([key, list]) =>
      [key, list.map(path => resolve(baseUrl, path))]));
    virtual[config] = JSON.stringify({ extends: parent, compilerOptions: { target: 'es2022', module: 'nodenext', moduleResolution: 'nodenext', jsx: 'preserve', skipLibCheck: true, types: [], ...settings, paths: aliases }, files: roots, include: [] });
    const fs = createVirtualFileSystem(virtual);
    this.api = new API({ fs: {
      readFile: file => virtual[file],
      fileExists: file => file in virtual ? true : undefined,
      directoryExists: dir => fs.directoryExists?.(dir) ? true : undefined,
    } });
    try {
      this.snapshot = this.api.updateSnapshot({ openProjects: [config] });
      const project = this.snapshot.getProject(config);
      if (!project) throw new Error('TS7 could not open ' + config);
      this.project = project;
    } catch (error) {
      this.api.close();
      throw error;
    }
  }
  getSourceFile(file: string): SourceFile | undefined { return this.project.program.getSourceFile(resolve(file)); }
  private sources?: SourceFile[];
  getSourceFiles(): SourceFile[] {
    return this.sources ??= this.project.program.getSourceFileNames()
      .filter(name => !name.includes('/node_modules/') && !name.endsWith('.d.ts'))
      .map(name => this.getSourceFile(name)!).filter(Boolean);
  }
  getTypeChecker(): Project['checker'] { return this.project.checker; }
  dispose(): void { this.snapshot.dispose(); this.api.close(); }
  [Symbol.dispose](): void { this.dispose(); }
}
export function createCompileProgram(files: string[], options: CompileOptions = {}, sources: Record<string, string> = {}): CompileProgram {
  return new CompileProgram(files, options, sources);
}
