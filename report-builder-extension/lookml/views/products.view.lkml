view: products {
  sql_table_name: `bigquery-public-data.thelook_ecommerce.products` ;;

  dimension: id {
    primary_key: yes
    hidden: yes
    type: number
    sql: ${TABLE}.id ;;
  }

  dimension: department {
    type: string
    description: "Top-level merchandise department (Men or Women)."
    sql: ${TABLE}.department ;;
  }

  dimension: category {
    type: string
    description: "Product merchandising category within a department."
    sql: ${TABLE}.category ;;
  }

  dimension: brand {
    type: string
    description: "Brand or manufacturer of the product."
    sql: ${TABLE}.brand ;;
  }

  dimension: name {
    type: string
    label: "Product Name"
    description: "Full catalog display name of the product."
    sql: ${TABLE}.name ;;
  }

  dimension: cost {
    type: number
    value_format_name: usd
    description: "Wholesale unit cost of the product."
    sql: ${TABLE}.cost ;;
  }

  dimension: retail_price {
    type: number
    value_format_name: usd
    description: "Suggested list retail price."
    sql: ${TABLE}.retail_price ;;
  }

  measure: count {
    type: count
    label: "Product Count"
    description: "Distinct count of products."
  }
}
