import { For, Show } from 'solid-js';
import type { RecentEntry } from '../../../../preload/index';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import {
  FolderOpenIcon,
  DatabaseIcon,
  FileAudioIcon,
  Trash2Icon,
} from '../icons';

export interface WelcomeScreenProps {
  onPickFolder: () => void;
  recent: RecentEntry[];
  onOpenRecent: (folder: string) => void;
  onRemoveRecent: (folder: string, e: MouseEvent) => void;
}

export function WelcomeScreen(props: WelcomeScreenProps) {
  return (
    <div id="welcome-screen" class="w-full max-w-3xl mx-auto p-6 flex flex-col items-start gap-3">
        <h2 class="text-base font-semibold">Browse Catalogs</h2>
        <Button
          id="welcome-btn-choose-folder"
          variant="primary"
          size="md"
          onClick={props.onPickFolder}
          icon={<FolderOpenIcon size={16} />}
        >
          <span>Add or Open Catalog</span>
        </Button>

        {/* Local Catalogs List */}
        <Show when={props.recent.length > 0}>
          <div id="welcome-recent-databases" class="w-full bg-[#333d48] border border-[#535f6c] rounded-[3px] p-2.5 flex flex-col gap-1.5 text-left">
            <div id="welcome-recent-header" class="flex items-center gap-2 text-md font-semibold uppercase tracking-wider text-[#c1cbd5] px-1 pb-1 border-b border-[#535f6c]">
              <DatabaseIcon size={12} class="text-[#aac0d3]" />
              <span>Local Catalogs</span>
            </div>
            <div id="welcome-recent-list" class="flex flex-col gap-1 max-h-48 overflow-y-auto dcc-scroll pr-1">
              <For each={props.recent}>
                {(entry, i) => (
                  <div
                    id={`welcome-recent-entry-${i()}`}
                    class="flex items-center justify-between px-2 py-1.5 rounded-[2px] hover:bg-white/5 cursor-pointer text-md text-[#eff4f8] transition-colors group"
                    onClick={() => props.onOpenRecent(entry.folder)}
                  >
                    <div class="flex items-center gap-2 truncate min-w-0" title={entry.folder}>
                      <FileAudioIcon size={14} class="text-[#c1cbd5] shrink-0" />
                      <span class="truncate">{entry.folder}</span>
                    </div>
                    <IconButton
                      id={`welcome-recent-remove-btn-${i()}`}
                      size="xs"
                      tooltip="Hide catalog from this list"
                      onClick={(e) => props.onRemoveRecent(entry.folder, e)}
                    >
                      <Trash2Icon size={12} />
                    </IconButton>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>

    </div>
  );
}
