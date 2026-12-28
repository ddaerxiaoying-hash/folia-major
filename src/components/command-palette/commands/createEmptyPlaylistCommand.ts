import { ListPlus } from 'lucide-react';
import { omni } from '../../../services/onlineMusic/omni';
import { defineCommand } from '../commandFactories';
import type { CommandPaletteCommand } from '../types';

export const createEmptyPlaylistCommand: CommandPaletteCommand = defineCommand({
    id: 'create-empty-playlist',
    group: 'search',
    title: 'Create playlist',
    description: 'Create an empty playlist in the active account',
    icon: ListPlus,
    keywords: ['playlist', '新建歌单', '创建歌单'],
    requiresInput: true,
    isAvailable: () => Boolean(omni.emptyPlaylistTarget()),
    placeholder: context => context.shared.t('home.gridFolderPlaylistNamePlaceholder', 'Playlist name'),
    getPreview: (input, context) => {
        const account = omni.emptyPlaylistTarget();
        const name = input.trim() || context.shared.t('home.gridFolderPlaylistNamePlaceholder', 'Playlist name');
        return account ? [account.displayName, account.user?.nickname, name].filter(Boolean).join(' · ') : '';
    },
    execute: async (input, context) => {
        if (!input.trim() || !omni.emptyPlaylistTarget()) return false;
        try {
            const playlist = await omni.createEmptyPlaylist(input);
            context.shared.setStatusMsg({ type: 'success', text: context.shared.t('commandPalette.playlistCreated', 'Playlist created') + ' · ' + playlist.name });
            return true;
        } catch {
            context.shared.setStatusMsg({ type: 'error', text: context.shared.t('commandPalette.playlistCreateFailed', 'Check your playlist library before trying again.') });
            return false;
        }
    },
});
