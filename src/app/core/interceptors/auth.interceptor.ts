import { HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, throwError } from 'rxjs';
import { AuthService } from '../services/auth.service';

export const authInterceptor: HttpInterceptorFn = (req, next) => {
  const authService = inject(AuthService);
  const token = authService.getToken();

  if (token && req.url.startsWith('/api')) {
    const cloned = req.clone({
      setHeaders: { Authorization: `Bearer ${token}` },
    });
    return next(cloned).pipe(
      catchError((error: unknown) => {
        // An expired or no longer valid token ends the session instead of leaving
        // the app half-logged-in. A failed login is a normal 401 and is left alone.
        if (
          error instanceof HttpErrorResponse &&
          error.status === 401 &&
          req.url !== '/api/auth/login'
        ) {
          authService.logout();
        }
        return throwError(() => error);
      })
    );
  }

  return next(req);
};
