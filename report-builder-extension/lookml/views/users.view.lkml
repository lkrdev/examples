view: users {
  sql_table_name: `bigquery-public-data.thelook_ecommerce.users` ;;

  dimension: id {
    primary_key: yes
    hidden: yes
    type: number
    sql: ${TABLE}.id ;;
  }

  dimension: country {
    type: string
    description: "Customer country."
    sql: ${TABLE}.country ;;
  }

  dimension: state {
    type: string
    description: "Customer state or region."
    sql: ${TABLE}.state ;;
  }

  dimension: gender {
    type: string
    description: "Customer gender."
    sql: ${TABLE}.gender ;;
  }

  dimension: traffic_source {
    type: string
    description: "Acquisition channel that brought the customer to the store."
    sql: ${TABLE}.traffic_source ;;
  }

  measure: count {
    type: count
    label: "Customer Count"
    description: "Distinct count of customers."
  }
}
