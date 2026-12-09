import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { GlobalUtils } from './global-utils.js';

export interface LoginOptions {
	redirectTo?: string;
	rememberMe?: boolean;
}

export class PageUtils {
	protected page: Page;
	protected globalUtils: GlobalUtils;
	private pendingLogin: { username: string; password: string; options: LoginOptions } | null = null;

	constructor( page: Page, globalUtils: GlobalUtils ) {
		this.page = page;
		this.globalUtils = globalUtils;
	}

	/**
	 * Login via the wp-login.php page, then get redirected to the given URL
	 */
	async loginViaPage( username: string, password: string, { redirectTo = '/wp-admin/', rememberMe = false }: LoginOptions = {} ): Promise<void> {
		await this.page.goto( `/wp-login.php?redirect_to=${ encodeURIComponent( redirectTo ) }` );
		await this.page.fill( 'input[name="log"]', username );
		await this.page.fill( 'input[name="pwd"]', password );
		await this.page.locator( '#rememberme' ).setChecked( rememberMe );
		await this.page.locator( '#wp-submit' ).click();

		// Wait for the redirect to complete before returning, otherwise a subsequent
		// navigation can race the login request and land without the auth cookie.
		await this.page.waitForURL( ( url ) => ! url.pathname.endsWith( '/wp-login.php' ) );

		// WP returns a 200 for a failed login, so assert on the logged-in state instead. This checks the cookie
		// rather than the admin bar because some redirect targets, such as fatal errors, don't show it.
		const cookies = await this.page.context().cookies();
		expect( cookies.some( ( cookie ) => cookie.name.startsWith( 'wordpress_logged_in_' ) ) ).toBe( true );
	}

	/**
	 * Login as part of the next `visit()` navigation, which avoids loading the dashboard after logging in
	 */
	loginOnNextVisit( username: string, password: string, options: Omit<LoginOptions, 'redirectTo'> = {} ): void {
		this.pendingLogin = { username, password, options };
	}

	protected async visit( url: string ): Promise<void> {
		if ( this.pendingLogin ) {
			const { username, password, options } = this.pendingLogin;
			this.pendingLogin = null;
			await this.loginViaPage( username, password, { ...options, redirectTo: url } );
			return;
		}

		await this.page.goto( url );
	}

	async visitAdminPage( path: string = '', queryString: string = '' ): Promise<void> {
		await this.visit( `/wp-admin/${path}${queryString ? '?' + queryString : ''}` );
	}

	async seeAdminSuccessNotice( text: string ): Promise<void> {
		await expect( this.page.locator( '.notice-success' ) ).toContainText( text );
	}

	async seeAdminWarningNotice( text: string ): Promise<void> {
		await expect( this.page.locator( '.notice-warning' ) ).toContainText( text );
	}

	async seeAdminErrorNotice( text: string ): Promise<void> {
		await expect( this.page.locator( '.notice-error' ) ).toContainText( text );
	}

	async seeAdminInfoNotice( text: string ): Promise<void> {
		await expect( this.page.locator( '.notice-info' ) ).toContainText( text );
	}

	async verifyLoggedInAs( username: string ): Promise<void> {
		const displayName = this.globalUtils.getUserDisplayName( username );
		await expect( this.page.locator( '#wpadminbar .display-name' ).first() ).toContainText( displayName );
	}

	async verifyLoggedOut(): Promise<void> {
		await expect( this.page.locator( '#wpadminbar .display-name' ) ).not.toBeVisible();
	}

	/**
	 * Verify that there are `count` cookies whose name starts with `namePrefix`, and that they persist
	 * beyond the browser session if `rememberMe` is true
	 */
	async verifyCookiePersistence( namePrefix: string, count: number, rememberMe: boolean ): Promise<void> {
		const expiries = ( await this.page.context().cookies() )
			.filter( ( { name } ) => name.startsWith( namePrefix ) )
			.map( ( { expires } ) => expires );
		expect( expiries, `Expected cookies with prefix ${namePrefix}` ).toHaveLength( count );

		for ( const expiry of expiries ) {
			if ( rememberMe ) {
				expect( expiry, `${namePrefix} cookie should persist` ).toBeGreaterThan( Date.now() / 1000 );
			} else {
				// Playwright reports -1 for a browser-session cookie.
				expect( expiry, `${namePrefix} cookie should expire with the browser session` ).toBe( -1 );
			}
		}
	}

	async canSeeThePageInLanguage( lang: string ): Promise<void> {
		await this.canSeeTheElementInLanguage( 'html', lang );
	}

	async canSeeTheElementInLanguage( selector: string, lang: string ): Promise<void> {
		await expect( this.page.locator( selector ) ).toHaveAttribute( 'lang', lang );
	}

	/**
	 * Disable the block editor's welcome guide and fullscreen mode for the given user. This needs
	 * a page to be loaded first so its localStorage can be written.
	 */
	async prepareBlockEditor( userId: number = 1 ): Promise<void> {
		const modernPreferences = {
			'core/edit-post': {
				fullscreenMode: false,
				welcomeGuide: false,
			},
		};

		this.globalUtils.runWPCLICommand( `user meta add ${userId} wp_persisted_preferences '${JSON.stringify( modernPreferences )}' --format=json` );

		// Older versions of the block editor read preferences from localStorage instead of user meta.
		await this.page.evaluate( ( userId ) => {
			const legacyPreferences = {
				'core/edit-post': {
					preferences: {
						features: {
							fullscreenMode: false,
							welcomeGuide: false,
						},
					},
				},
			};

			localStorage.setItem(
				`WP_DATA_USER_${userId}`,
				JSON.stringify( legacyPreferences )
			);
		}, userId );
	}

	async openCommandPaletteFromEditor(): Promise<void> {
		// The document bar in the post editor header was introduced in WordPress 6.5. Before
		// that the palette can only be opened with the keyboard shortcut.
		if ( ! this.globalUtils.isWordPressVersionAtLeast( 6.5 ) ) {
			await this.openCommandPaletteWithKeyboard();
			return;
		}

		await this.page.locator( '.editor-document-bar__command' ).click();
		await expect( this.page.locator( '[cmdk-input]' ) ).toBeVisible();
	}

	async openCommandPaletteWithKeyboard(): Promise<void> {
		// The shortcut is registered by a script which loads asynchronously, so pressing
		// it too early does nothing. Keep pressing until the palette appears.
		await expect( async () => {
			await this.page.keyboard.press( 'ControlOrMeta+k' );
			await expect( this.page.locator( '[cmdk-input]' ) ).toBeVisible( { timeout: 2000 } );
		} ).toPass();
	}

	async searchCommandPalette( query: string ): Promise<void> {
		await this.page.locator( '[cmdk-input]' ).fill( query );
	}

	/**
	 * Wait for a command with the given label to appear in the open command palette, then click it
	 */
	async runCommand( label: string ): Promise<void> {
		const command = this.page.locator( '[cmdk-item]', { hasText: label } );
		await expect( command.first() ).toBeVisible();
		await command.first().click();
	}
}
