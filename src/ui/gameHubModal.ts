import {
  GAME_EXPERIENCE_CATALOG,
  type GameExperienceEntry,
  type GameExperienceId,
} from '../platform/gameRegistry.js';

export interface GameHubModalCallbacks {
  onSelectExperience: (entry: GameExperienceEntry) => void;
}

/**
 * Unified Game Experience Launcher Modal.
 * Lets players pick between Chinese 8-Ball 2D (playable now) and the planned
 * independent 3D (Three.js) & Snooker sub-projects once registered.
 */
export class GameHubModal {
  private readonly backdropEl: HTMLDivElement;
  private readonly callbacks: GameHubModalCallbacks;
  private readonly cardButtons = new Map<GameExperienceId, HTMLButtonElement>();
  private activeId: GameExperienceId = 'chinese-8ball-2d';
  private readonly cleanups: Array<() => void> = [];

  constructor(callbacks: GameHubModalCallbacks) {
    this.callbacks = callbacks;

    const backdrop = document.createElement('div');
    backdrop.className = 'hub-modal-backdrop';
    backdrop.hidden = true;
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', '选择台球玩法项目');
    this.backdropEl = backdrop;

    const dialog = document.createElement('div');
    dialog.className = 'hub-modal-dialog';

    const header = document.createElement('div');
    header.className = 'hub-modal-header';

    const headerText = document.createElement('div');
    const title = document.createElement('h2');
    title.className = 'hub-modal-title';
    title.textContent = '台球玩法大厅 · 多项目统一入口';
    const subtitle = document.createElement('p');
    subtitle.className = 'hub-modal-sub';
    subtitle.textContent =
      '共享同一套 3D 刚体物理内核；3D 渲染与斯诺克规则将作为独立子项目接入，统一在此自由切换。';
    headerText.append(title, subtitle);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'hub-modal-close';
    closeBtn.textContent = '✕';
    closeBtn.setAttribute('aria-label', '关闭玩法大厅');
    const onClose = (): void => this.close();
    closeBtn.addEventListener('click', onClose);
    this.cleanups.push(() => closeBtn.removeEventListener('click', onClose));

    header.append(headerText, closeBtn);

    const grid = document.createElement('div');
    grid.className = 'hub-modal-grid';

    for (const entry of GAME_EXPERIENCE_CATALOG) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `hub-game-card is-${entry.status}`;
      card.dataset.experienceId = entry.id;

      const cardTop = document.createElement('div');
      cardTop.className = 'hub-game-card-top';

      const cardTitle = document.createElement('span');
      cardTitle.className = 'hub-game-card-title';
      cardTitle.textContent = entry.title;

      const badge = document.createElement('span');
      badge.className = `hub-game-badge is-${entry.status}`;
      badge.textContent = entry.id === this.activeId ? '当前游玩' : entry.badge;

      cardTop.append(cardTitle, badge);

      const summary = document.createElement('p');
      summary.className = 'hub-game-summary';
      summary.textContent = entry.summary;

      const note = document.createElement('p');
      note.className = 'hub-game-note';
      note.textContent = entry.roadmapNote;

      card.append(cardTop, summary, note);

      const onCardClick = (): void => {
        if (entry.status === 'playable') {
          this.activeId = entry.id;
          this.syncActiveState();
        }
        this.callbacks.onSelectExperience(entry);
        if (entry.status === 'playable') {
          this.close();
        }
      };
      card.addEventListener('click', onCardClick);
      this.cleanups.push(() => card.removeEventListener('click', onCardClick));

      this.cardButtons.set(entry.id, card);
      grid.append(card);
    }

    dialog.append(header, grid);
    backdrop.append(dialog);
    document.body.append(backdrop);

    const onBackdropClick = (e: MouseEvent): void => {
      if (e.target === backdrop) {
        this.close();
      }
    };
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !this.backdropEl.hidden) {
        this.close();
      }
    };
    backdrop.addEventListener('click', onBackdropClick);
    window.addEventListener('keydown', onKeyDown);
    this.cleanups.push(() => {
      backdrop.removeEventListener('click', onBackdropClick);
      window.removeEventListener('keydown', onKeyDown);
    });

    this.syncActiveState();
  }

  public open(): void {
    this.backdropEl.hidden = false;
  }

  public close(): void {
    this.backdropEl.hidden = true;
  }

  public destroy(): void {
    for (const fn of this.cleanups) {
      fn();
    }
    this.cleanups.length = 0;
    this.backdropEl.remove();
  }

  private syncActiveState(): void {
    for (const [id, btn] of this.cardButtons) {
      btn.classList.toggle('is-active', id === this.activeId);
    }
  }
}
