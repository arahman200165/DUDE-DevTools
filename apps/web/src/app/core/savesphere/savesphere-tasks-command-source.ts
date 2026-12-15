import { Injectable, inject } from '@angular/core';
import { Router } from '@angular/router';
import { COMMAND_SOURCE, CommandSource, PaletteCommand } from '../../shared/models/command-source.model';
import { SAVESPHERE } from './savesphere.token';

/**
 * Command Palette source for tasks (32-SS5, Milestone 1015, PD-247): three static entries that only navigate to the lazy Agenda route, `New task…` (opens quick add), `Agenda` and `Today's tasks`. They exist only
 * where the inbox does (Hub web, the Agenda's own availability), reach no code of the Agenda chunk and read nothing on startup, so the initial bundle grows by this one small class (PD-262).
 */
@Injectable()
export class SaveSphereTasksCommandSource implements CommandSource {
  private readonly port = inject(SAVESPHERE);
  private readonly router = inject(Router);

  commands(): readonly PaletteCommand[] {
    if (!this.port.available || this.port.capabilities.structure !== true) return [];
    const open = (id: string, title: string, keywords: readonly string[], queryParams: Record<string, string>, description: string): PaletteCommand => ({
      id: `savesphere:${id}`, kind: 'savesphere', title, keywords, description, execute: async () => void (await this.router.navigate(['/savesphere/agenda'], { queryParams })),
    });
    return [
      open('new-task', 'New task…', ['task', 'todo', 'add', 'create', 'quick', 'remind', 'savesphere'], { new: '1' }, 'Adds a task from a line like “call mum tomorrow 5pm !high”, shown before it is saved'),
      open('agenda', 'Agenda', ['tasks', 'todo', 'upcoming', 'overdue', 'savesphere'], {}, 'Your tasks by Today, Upcoming, Overdue, No date and Done'),
      open("today-tasks", "Today's tasks", ['tasks', 'todo', 'due', 'agenda', 'savesphere'], { bucket: 'today' }, 'The tasks due today'),
    ];
  }
}
