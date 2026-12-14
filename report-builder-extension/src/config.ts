export const CONFIG = {
  lookmlDashboardId: 'report_column_extension::report_builder',
  /** Zero-tile LookML dashboard used to force Looker's client cache to refetch UDD metadata. */
  blankDashboardId: 'report_column_extension::blank',
  parentFilter: {
    label: 'Department',
    dashboardFilterName: 'Department',
    exploreField: 'products.department',
  },
  childFilter: {
    label: 'Category',
    dashboardFilterName: 'Category',
    exploreField: 'products.category',
  },
  /** Named Looker theme with show_dashboard_header: false and zero margins. */
  embedThemeName: 'minimal',
  /** Inline `_theme` overrides sent on initial dashboard boot + every loadDashboard. */
  embedTheme: {
    show_dashboard_header: false,
    show_filters_bar: false,
    show_title: false,
    show_last_updated_indicator: false,
    show_reload_data_icon: false,
    show_dashboard_menu: false,
    show_filters_toggle: false,
    background_color: '#ffffff',
    tile_background_color: '#ffffff',
    tile_shadow: false,
    box_shadow: 'none',
    border_radius: '0px',
    page_margin_top: '0px',
    page_margin_bottom: '0px',
    page_margin_sides: '0px',
    column_gap_size: '0px',
    row_gap_size: '0px',
  },
} as const
