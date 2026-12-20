import {createRouter, createWebHistory} from 'vue-router'

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    {path: '/', redirect: '/admin'},
    {
      path: '/admin/login',
      name: 'login',
      component: () => import('./views/AdminLogin.vue'),
      meta: {public: true, layout: 'plain'},
    },
    {
      path: '/admin',
      name: 'projects',
      component: () => import('./views/AdminProjects.vue'),
    },
    {
      path: '/admin/projects/:id',
      name: 'project',
      component: () => import('./views/AdminProjectEdit.vue'),
    },
    {
      path: '/ar/:code',
      name: 'player',
      component: () => import('./views/ArPlayer.vue'),
      meta: {public: true, layout: 'plain'},
    },
    {
      path: '/lab',
      name: 'lab',
      component: () => import('./views/ArLab.vue'),
      meta: {public: true, layout: 'plain'},
    },
    {path: '/:pathMatch(.*)*', redirect: '/admin'},
  ],
})
