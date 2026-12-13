# Loqum Development Guidelines

These instructions apply throughout the repository.

## Development principles

- Prefer simple, maintainable implementations.
- Inspect existing implementations before making changes.
- Reuse existing components, services and utilities.
- Avoid premature abstraction and unnecessary complexity.
- Do not introduce dependencies or compatibility layers
  without a demonstrated need.
- Preserve unrelated functionality and existing source changes.

## UI development standards

Maintain a consistent visual identity across admin,
employer and professional interfaces.

Prefer existing Metronic, Bootstrap and KeenIcons
utilities before introducing custom implementations.

### Horizontal navigation tabs

All horizontal navigation tabs must use:

- views/partials/navigation-tabs.ejs
- public/css/loqum-shared.css

The component supports route-based navigation and
Bootstrap content-panel navigation.

Maintain consistent height, spacing, padding, typography,
rounded corners, colours, active states, hover states,
keyboard focus and responsive behaviour.

Individual pages supply their labels, destinations,
contextual icons, active states and applicable counts
or attention indicators.

Do not independently style horizontal navigation tabs.

### Icons

- KeenIcons Duotone is the standard icon library.
- All horizontal navigation tabs should have relevant
  contextual icons.
- Icons precede their associated tab labels.
- Maintain consistent icon size, alignment and spacing.
- Active icons inherit the active text colour.
- Reuse existing working KeenIcons definitions where appropriate.
- Confirm icon names and Duotone path counts when introducing
  unfamiliar icons.
- Pages supply icon and iconPaths directly to the
  reusable navigation component.
- Do not introduce a central icon registry, separate
  icon renderer or global icon configuration without
  a demonstrated maintenance need.

### Select2 dropdowns

- Use the existing Metronic Select2 implementation for
  styled application dropdowns.
- Do not install another dropdown library.
- Use data-control="select2" where appropriate.
- Use full available width for form and filter dropdowns.
- Disable search for short, fixed option lists.
- Retain search for longer or searchable option lists.
- Initialise Select2 without creating duplicate instances.
- Ensure change handlers work with Select2-generated events.
- Preserve native select behaviour if Select2 is unavailable.
- Synchronise displayed values after programmatic changes,
  form resets and dynamic option updates.
- Verify dropdown behaviour within modals and hidden tab panels.
- Preserve existing option values, validation and submission logic.
- Do not initialise every select globally without checking
  its existing behaviour.

### Shared styling

- Use public/css/loqum-shared.css for reusable styles.
- Prefer existing theme variables and utilities.
- Scope custom CSS to its intended component.
- Avoid duplicated CSS and unnecessary inline styling.

### Reusable components

Create reusable components when they solve established
duplication, consistency or maintenance problems.

Do not abstract functionality solely for hypothetical
future requirements.

Components should accept page-specific configuration
without requiring internal changes for every new consumer.

### Navigation distinctions

Horizontal page and content tabs use the shared
navigation component.

Vertical profile menus, application sidebars,
breadcrumbs, action buttons and filters retain
their appropriate interaction patterns.

### Filters and results

- Present grouped filters in a dedicated card, separate
  from the results table or listing.
- Use compact, responsive, multi-column layouts.
- Use Select2 for appropriate dropdown filters.
- Prefer searchable, human-readable employer and branch
  selections over manual database ID entry.
- Preserve exact ID lookups where operationally necessary.
- Provide one Apply filters and one Clear filters action
  for grouped filters.
- Preserve all supported filter options when no records exist.
- Reset pagination when filters change.
- Place pagination and page-size controls in the results section.

### Navigation and headings

- Avoid duplicating the page heading inside content cards.
- Do not duplicate sidebar navigation unnecessarily.
- Use shared navigation tabs only for genuine tab navigation.
- Do not present ordinary navigation shortcuts as tabs.

### Refresh behaviour

- Avoid unnecessary generic Refresh buttons.
- Refresh affected data automatically after successful actions.
- Retain manual refresh controls only where they provide
  meaningful operational value.
- Preserve reconciliation and recovery mechanisms.
- Distinguish ordinary refresh from verification rechecks,
  payment retries and external provider operations.

## Existing functionality

UI changes must not unnecessarily alter:

- Backend business logic.
- Routes and endpoint contracts.
- Authentication and authorisation.
- Financial safeguards.
- Database schemas.
- Existing JavaScript behaviour.
- Form validation and submission behaviour.

## Administrator access

- Keep the platform role `admin` for both Admin and Super Admin.
- Administrative access management is Super Admin-only; operational and financial permissions remain shared.
- Enforce access changes on the server through the administrator access service and record an audit event.
- Never expose administrator registration through public signup or employer invitations.
- Bootstrap only an explicitly selected, existing verified administrator. Do not auto-promote legacy accounts.
- Prevent self-demotion, self-suspension and self-revocation; preserve an active Super Admin through transactional actor fencing.
- Invalidate administrator sessions when access levels or account access change.

## Validation and maintenance

- Inspect affected files and their consumers.
- Validate modified templates and scripts.
- Run relevant regression tests.
- Verify responsive layouts and interactive behaviour.
- Report untested behaviour and validation limitations.
- Do not commit, push or deploy without explicit approval.

Extend these guidelines only when further repository
conventions have been reviewed and agreed.
