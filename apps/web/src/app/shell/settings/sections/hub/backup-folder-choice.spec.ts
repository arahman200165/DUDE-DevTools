import { TestBed } from '@angular/core/testing';
import { BackupFolderChoice } from './backup-folder-choice';

describe('BackupFolderChoice', () => {
  it('is one value for every panel, as main keeps one folder per session', () => {
    TestBed.inject(BackupFolderChoice).folder.set('E:\\Backups');
    expect(TestBed.inject(BackupFolderChoice).folder()).toBe('E:\\Backups');
  });
});
