import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

export interface LoginOptions {
	redirectTo?: string;
	rememberMe?: boolean;
}

export class PageUtils {
	protected page: Page;
	private pendingLogin: { username: string; password: string; options: LoginOptions } | null = null;

	constructor( page: Page ) {
		this.page = page;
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
}
