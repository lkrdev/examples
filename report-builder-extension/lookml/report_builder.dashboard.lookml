- dashboard: report_builder
  title: Report Builder
  layout: newspaper
  preferred_viewer: dashboards-next
  show_filters_bar: false
  crossfilter_enabled: true
  elements:
  - title: Report Table
    name: Report Table
    model: report_column_extension
    explore: order_items
    type: looker_grid
    fields:
    - products.department
    - products.category
    - order_items.count
    - order_items.order_count
    - order_items.total_sale_price
    - order_items.total_gross_margin
    sorts:
    - order_items.total_sale_price desc
    limit: 500
    listen:
      Department: products.department
      Category: products.category
    row: 0
    col: 0
    width: 24
    height: 12
  filters:
  - name: Department
    title: Department
    type: field_filter
    default_value: ''
    allow_multiple_values: true
    required: false
    model: report_column_extension
    explore: order_items
    listens_to_filters: []
    field: products.department
  - name: Category
    title: Category
    type: field_filter
    default_value: ''
    allow_multiple_values: true
    required: false
    model: report_column_extension
    explore: order_items
    listens_to_filters:
    - Department
    field: products.category
