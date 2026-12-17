import type { StorageConfig } from '../config.ts';
import { LibraryCoordinator } from '../consistency/LibraryCoordinator.ts';
import { LocalFsBlobStore } from '../fs/LocalFsBlobStore.ts';
import type { IBlobStore, ILibraryRepository } from '../interfaces.ts';
import { SqliteLibraryRepository } from '../sqlite/SqliteLibraryRepository.ts';

export interface LocalStorageRuntimeBundle {
  readonly config: StorageConfig;
  readonly repository: SqliteLibraryRepository;
  readonly blobStore: LocalFsBlobStore;
  readonly coordinator: LibraryCoordinator;
  readonly repoInterface: ILibraryRepository;
  readonly blobInterface: IBlobStore;
  close(): void;
}

/**
 * Instantiates concrete local-first SQLite + Content-Addressed Filesystem adapters
 * from validated StorageConfig.
 */
export function createLocalStorageAdapters(config: StorageConfig): LocalStorageRuntimeBundle {
  const repository = new SqliteLibraryRepository(config.local.sqlitePath, {
    durableAcrossDeployments: config.durableAcrossDeployments,
  });
  const blobStore = new LocalFsBlobStore(config.local.blobRootDir, {
    durableAcrossDeployments: config.durableAcrossDeployments,
  });
  const coordinator = new LibraryCoordinator(repository, blobStore);

  return {
    config,
    repository,
    blobStore,
    coordinator,
    repoInterface: repository,
    blobInterface: blobStore,
    close: () => repository.close(),
  };
}
