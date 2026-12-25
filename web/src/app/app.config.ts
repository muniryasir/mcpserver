import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { type ApplicationConfig, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, type Routes, withComponentInputBinding, withInMemoryScrolling } from '@angular/router';
import { needs, sessionEnded, signedIn } from './session';

const routes: Routes = [
  { path: 'sign-in', title: 'Sign in | Countersign', loadComponent: () => import('./pages/sign-in') },
  {
    path: '', canActivate: [signedIn], loadComponent: () => import('./shell'), children: [
      { path: '', title: 'Inbox | Countersign', loadComponent: () => import('./pages/inbox') },
      { path: 'proposals/:id', title: 'Proposal | Countersign', loadComponent: () => import('./pages/proposal') },
      { path: 'password', title: 'Your password | Countersign', loadComponent: () => import('./pages/password') },
      { path: 'orders', title: 'Orders | Countersign', loadComponent: () => import('./pages/orders') },
      { path: 'orders/:id', title: 'Order | Countersign', loadComponent: () => import('./pages/order') },
      { path: 'agent', title: 'Agent | Countersign', canActivate: [needs('SUPPORT')], loadComponent: () => import('./pages/agent') },
      { path: 'agent/:id', title: 'Agent | Countersign', canActivate: [needs('SUPPORT')], loadComponent: () => import('./pages/agent') },
      { path: 'costs', title: 'Costs | Countersign', loadComponent: () => import('./pages/costs') },
      { path: 'log', title: 'Action log | Countersign', loadComponent: () => import('./pages/log') },
      { path: 'settings', title: 'Settings | Countersign', canActivate: [needs('ADMIN')], loadComponent: () => import('./pages/settings') },
    ],
  },
  { path: '**', redirectTo: '' },
];

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    provideHttpClient(withInterceptors([sessionEnded])),
    provideRouter(routes, withComponentInputBinding(), withInMemoryScrolling({ scrollPositionRestoration: 'enabled' })),
  ],
};
