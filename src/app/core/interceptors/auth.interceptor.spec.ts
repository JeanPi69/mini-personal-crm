import { TestBed } from '@angular/core/testing';
import {
  provideHttpClient,
  HttpErrorResponse,
  HttpRequest,
  HttpHandlerFn,
  HttpResponse,
} from '@angular/common/http';
import { provideHttpClientTesting } from '@angular/common/http/testing';
import { provideZonelessChangeDetection } from '@angular/core';
import { of, throwError } from 'rxjs';
import { authInterceptor } from './auth.interceptor';
import { AuthService } from '../services/auth.service';

describe('authInterceptor', () => {
  const runInterceptor = (req: HttpRequest<unknown>, token: string | null) => {
    const mockAuthService = { getToken: () => token };
    TestBed.overrideProvider(AuthService, { useValue: mockAuthService });

    let capturedReq: HttpRequest<unknown> | undefined;
    const mockNext: HttpHandlerFn = (r) => {
      capturedReq = r as HttpRequest<unknown>;
      return of(new HttpResponse({ status: 200 }));
    };

    TestBed.runInInjectionContext(() => authInterceptor(req, mockNext));
    return capturedReq;
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
      ],
    });
  });

  it('should add Authorization header for /api requests when token exists', () => {
    const req = new HttpRequest('GET', '/api/contacts');
    const result = runInterceptor(req, 'mytoken');
    expect(result?.headers.get('Authorization')).toBe('Bearer mytoken');
  });

  it('should NOT add Authorization header when no token', () => {
    const req = new HttpRequest('GET', '/api/contacts');
    const result = runInterceptor(req, null);
    expect(result?.headers.get('Authorization')).toBeNull();
  });

  it('should NOT add Authorization header for non-API requests', () => {
    const req = new HttpRequest('GET', '/assets/logo.png');
    const result = runInterceptor(req, 'mytoken');
    expect(result?.headers.get('Authorization')).toBeNull();
  });

  it('should pass through the original request URL unchanged', () => {
    const req = new HttpRequest('GET', '/api/deals');
    const result = runInterceptor(req, 'tok');
    expect(result?.url).toBe('/api/deals');
  });

  describe('on error responses', () => {
    const runWithError = (req: HttpRequest<unknown>, token: string | null, status: number) => {
      const logout = jasmine.createSpy('logout');
      TestBed.overrideProvider(AuthService, { useValue: { getToken: () => token, logout } });
      const error = new HttpErrorResponse({ status, url: req.url });
      const mockNext: HttpHandlerFn = () => throwError(() => error);

      let received: unknown;
      TestBed.runInInjectionContext(() =>
        authInterceptor(req, mockNext).subscribe({ error: (e) => (received = e) })
      );
      return { logout, received, error };
    };

    it('should log out when an authenticated /api request returns 401', () => {
      const { logout, received, error } = runWithError(
        new HttpRequest('GET', '/api/contacts'),
        'expired',
        401
      );
      expect(logout).toHaveBeenCalledTimes(1);
      expect(received).toBe(error);
    });

    it('should NOT log out when the login request returns 401', () => {
      const req = new HttpRequest('POST', '/api/auth/login', { email: 'a', password: 'b' });
      const { logout, received, error } = runWithError(req, 'old', 401);
      expect(logout).not.toHaveBeenCalled();
      expect(received).toBe(error);
    });

    it('should NOT log out on 401 when no token was sent', () => {
      const { logout } = runWithError(new HttpRequest('GET', '/api/contacts'), null, 401);
      expect(logout).not.toHaveBeenCalled();
    });

    it('should NOT log out on other error statuses', () => {
      const { logout, received, error } = runWithError(
        new HttpRequest('GET', '/api/contacts'),
        'tok',
        500
      );
      expect(logout).not.toHaveBeenCalled();
      expect(received).toBe(error);
    });
  });
});
