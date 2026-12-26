    (() => {
      if (new URLSearchParams(location.search).get('motion') === 'static' || document.documentElement.dataset.motion === 'static') return;

      for (const root of document.querySelectorAll('[data-explore-root]')) {
        const diagram = root.querySelector('svg');
        const nodes = [...diagram.querySelectorAll('g[data-node]')];
        const edges = [...diagram.querySelectorAll('g[data-from][data-to][data-kind]')];
        const filters = [...root.querySelectorAll('input[data-filter]')];
        const details = new Map([...root.querySelectorAll('[data-detail]')].map(detail => [detail.dataset.detail, detail]));
        const status = root.querySelector('[data-status]');
        let pinned = null;
        let hovered = null;
        let focused = null;

        function render() {
          const active = pinned || hovered || focused;
          const kindEnabled = new Map(filters.map(filter => [filter.dataset.filter, filter.checked]));
          const neighbors = new Set([active]);
          for (const edge of edges) {
            const { from, to, kind } = edge.dataset;
            const visible = kindEnabled.get(kind) !== false;
            const connected = from === active || to === active;
            edge.classList.toggle('is-filtered', !visible);
            edge.classList.toggle('is-dimmed', Boolean(active) && !connected);
            if (visible && connected) {
              neighbors.add(from);
              neighbors.add(to);
            }
          }
          for (const node of nodes) {
            node.classList.toggle('is-dimmed', Boolean(active) && !neighbors.has(node.dataset.node));
            node.setAttribute('aria-pressed', String(node.dataset.node === pinned));
          }
          for (const [id, detail] of details) detail.classList.toggle('is-selected', id === pinned);
          if (status) {
            const detail = details.get(pinned);
            const selected = nodes.find(node => node.dataset.node === pinned);
            const names = filters.filter(filter => filter.checked).map(filter => filter.labels[0]?.textContent.trim() || filter.dataset.filter);
            const summary = names.length === filters.length ? status.dataset.overview : names.join(' · ') || status.dataset.none;
            const message = [selected?.getAttribute('aria-label'), detail?.querySelector('dd')?.textContent, summary].filter(Boolean).join(' · ');
            if (status.textContent !== message) status.textContent = message;
          }
        }

        function reset() {
          pinned = hovered = focused = null;
          for (const filter of filters) filter.checked = true;
          render();
        }

        diagram.setAttribute('role', 'group');
        for (const node of nodes) {
          const id = node.dataset.node;
          node.setAttribute('role', 'button');
          node.setAttribute('tabindex', '0');
          node.addEventListener('pointerenter', event => {
            if (event.pointerType === 'touch') return;
            hovered = id;
            render();
          });
          node.addEventListener('pointerleave', () => {
            hovered = null;
            render();
          });
          node.addEventListener('focus', () => {
            hovered = null;
            focused = id;
            render();
          });
          node.addEventListener('blur', () => {
            focused = null;
            render();
          });
          function pin() {
            pinned = id;
            render();
          }
          node.addEventListener('click', pin);
          node.addEventListener('keydown', event => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              pin();
            }
          });
        }
        diagram.addEventListener('click', event => {
          if (!event.target.closest('[data-node]')) reset();
        });
        root.addEventListener('keydown', event => {
          if (event.key === 'Escape') reset();
        });
        root.querySelector('[data-reset]')?.addEventListener('click', reset);
        for (const filter of filters) filter.addEventListener('change', render);
        for (const control of root.querySelectorAll('[data-explore-ui]')) control.hidden = false;
        render();
      }
    })();
