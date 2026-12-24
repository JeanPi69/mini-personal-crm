import { provideZonelessChangeDetection } from '@angular/core';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { User } from '../../core/models/user.model';
import { UserFormComponent } from './user-form/user-form.component';
import { UserListComponent } from './user-list/user-list.component';

const demoUser: User = {
  id: '1',
  name: 'Admin User',
  email: 'admin@test.com',
  role: 'admin',
  avatar: 'AU',
  createdAt: '2024-01-01T00:00:00.000Z',
  isProtected: true,
};
const otherUser: User = {
  id: '2',
  name: 'Other User',
  email: 'other@test.com',
  role: 'user',
  avatar: 'OU',
  createdAt: '2024-01-02T00:00:00.000Z',
};

describe('User management', () => {
  let http: HttpTestingController;
  let navigate: jasmine.Spy;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
      ],
    });
    http = TestBed.inject(HttpTestingController);
    navigate = spyOn(TestBed.inject(Router), 'navigate').and.resolveTo(true);
  });

  afterEach(() => http.verify());

  it('list offers edit and delete only for users that are not demo users', async () => {
    const fixture = TestBed.createComponent(UserListComponent);
    fixture.detectChanges();
    http.expectOne('/api/users').flush([demoUser, otherUser]);
    await fixture.whenStable();

    const rows: HTMLElement[] = Array.from(fixture.nativeElement.querySelectorAll('tbody tr'));
    expect(rows[0].textContent).toContain('Demo user');
    expect(rows[0].querySelector('[title="Edit"], [title="Delete"]')).toBeNull();
    expect(rows[1].textContent).not.toContain('Demo user');
    expect(rows[1].querySelector('[title="Edit"]')).not.toBeNull();
    expect(rows[1].querySelector('[title="Delete"]')).not.toBeNull();
  });

  function openForm(user: User) {
    const fixture = TestBed.createComponent(UserFormComponent);
    fixture.componentRef.setInput('id', user.id);
    fixture.detectChanges();
    http.expectOne(`/api/users/${user.id}`).flush(user);
    return fixture.componentInstance;
  }

  it('form sends no password when it is left blank on edit', () => {
    const form = openForm(otherUser);
    form.form.controls.name.setValue('Renamed');
    form.onSubmit();

    const req = http.expectOne('/api/users/2');
    expect(req.request.method).toBe('PUT');
    expect(req.request.body.name).toBe('Renamed');
    expect('password' in req.request.body).toBeFalse();
    req.flush(otherUser);
  });

  it('form sends the new password when one is typed on edit', () => {
    const form = openForm(otherUser);
    form.form.controls.password.setValue('secret2');
    form.onSubmit();

    const req = http.expectOne('/api/users/2');
    expect(req.request.body.password).toBe('secret2');
    req.flush(otherUser);
  });

  it('form goes back to the list when a demo user is opened by URL', () => {
    openForm(demoUser);
    expect(navigate).toHaveBeenCalledOnceWith(['/admin/users']);
  });
});
