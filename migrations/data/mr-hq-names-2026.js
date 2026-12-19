/**
 * MR headquarters (HQ) names supplied by the client (19 Dec 2026), one per
 * line, as given (the "HQ Name" heading left out). The migration trims them
 * and drops repeats ignoring case; an MR can still type an HQ not listed.
 */
const RAW = `
Adilabad
Agar Malwa
Agra
Ahilyanagar
Ahmedabad
Aizawl
Ajmer
Akola
Alappuzha
Aligarh
Alipurduar
Alirajpur
Alluri Sitharama Raju
Almora
Alwar
Amalner
Ambaji
Ambala
Ambedkar Nagar
Amethi
Amravati
Amreli
Amritsar
Amroha
Anakapalli
Anand
Ananthapuramu
Anantnag
Angul
Anjar
Anjaw
Annamayya
Anupgarh
Anuppur
Araria
Aravalli
Ariyalur
Arwal
Ashoknagar
Auraiya
Aurangabad
Ayodhya
Azamgarh
Badnawar
Bagalkot
Bageshwar
Baghpat
Bahraich
Bajali
Baksa
Balaghat
Balangir
Balasore
Ballari
Ballia
Balod
Baloda Bazar
Balotra
Balrampur
Banaskantha
Banda
Bandipora
Banka
Bankura
Banswara
Bapatla
Barabanki
Baramulla
Baran
Bardoli
Bareilly
Bargarh
Bari
Barmer
Barnala
Barpeta
Barwani
Bastar
Basti
Bathinda
Bayana
Beawar
Beed
Begusarai
Behror
Belagavi
Bellary
Bemetara
Bengaluru
Bengaluru Rural
Bengaluru Urban
Betul
Bhachau
Bhadohi
Bhadra
Bhadradri Kothagudem
Bhadrak
Bhagalpur
Bhandara
Bharatpur
Bharuch
Bhavnagar
Bhiloda
Bhilwara
Bhind
Bhinmal
Bhiwadi
Bhiwani
Bhojpur
Bhopal
Bhubaneswar
Bhuj
Bhusawal
Bichom
Bidar
Bijapur
Bijapur /Vijayapura
Bijnor
Bikaner
Bilaspur
Birbhum
Bishnupur
Biswanath
Bokaro
Bongaigaon
Botad
Boudh
Budaun
Budgam
Bulandshahr
Buldhana
Bundi
Burhanpur
Buxar
Cachar
Central Delhi
Chalisgaon
Chamarajanagar
Chamba
Chamoli
Champawat
Champhai
Chandauli
Chandel
Chandigarh
Chandrapur
Changlang
Charaideo
Charkhi Dadri
Chatra
Chengalpattu
Chennai
Chhatarpur
Chhatrapati Sambhajinagar
Chhindwara
Chhota Udaipur
Chikkaballapur
Chikkamagaluru
Chirang
Chitradurga
Chitrakoot
Chittoor
Chittorgarh
Chümoukedima
Churachandpur
Churu
Coimbatore
Cooch Behar
Cuddalore
Cuttack
Dadra and Nagar Haveli
Dahod
Dakshin Dinajpur
Dakshina Kannada
Daman
Damoh
Dang
Dantewada
Darbhanga
Darjeeling
Darrang
Datia
Dausa
Davanagere
Davangere
Deeg
Deesa
Dehradun
Delhi NCR
Deogarh
Deoghar
Deoria
Devbhoomi Dwarka
Devgadh Baria
Dewas
Dhalai
Dhamtari
Dhanbad
Dhanpur
Dhar
Dharashiv
Dharmapuri
Dharwad
Dhemaji
Dhenkanal
Dholpur
Dhrangadhra
Dhubri
Dhule
Dibang Valley
Dibrugarh
Didwana
Didwana-Kuchaman
Dima Hasao
Dimapur
Dindigul
Dindori
Diu
Doda
Dr. B.R. Ambedkar Konaseema
Dudu
Dumka
Dungarpur
Durg
East Champaran
East Delhi
East Garo Hills
East Godavari
East Jaintia Hills
East Kameng
East Khasi Hills
East Siang
East Singhbhum
Eastern West Khasi Hills
Eluru
Ernakulam
Erode
Etah
Etawah
Faridabad
Faridkot
Farrukhabad
Fatehabad
Fatehgarh Sahib
Fatehpur
Fazilka
Ferozepur
Firozabad
Gadag
Gadchiroli
Gajapati
Ganderbal
Gandhidham
Gandhinagar
Gangapur City
Gangtok
Ganjam
Garbada
Garhwa
Gariaband
Gaurela-Pendra-Marwahi
Gautam Buddha Nagar
Gaya
Ghaziabad
Ghazipur
Gir Somnath
Giridih
Goalpara
Godda
Godhra
Golaghat
Gomati
Gonda
Gondia
Gopalganj
Gorakhpur
Gumla
Guna
Guntur
Gurdaspur
Gurugram
Guwahati
Gwalior
Gyalshing
Hailakandi
Halol
Halvad
Hamirpur
Hanumakonda
Hanumangarh
Hapur
Harda
Hardoi
Haridwar
Hassan
Hathras
Haveri
Hazaribagh
Himatnagar
Hinganghat
Hingoli
Hisar
Hnahthial
Hojai
Hooghly
Hoshiarpur
Howrah
Hubballi-Dharwad
Hyderabad
Ichalkaranji
Idar
Idukki
Imphal East
Imphal West
Indore
Jabalpur
Jagatsinghpur
Jagtial
Jaipur
Jaipur Rural
Jaisalmer
Jajpur
Jalandhar
Jalaun
Jalgaon
Jalna
Jalore
Jalpaiguri
Jammu
Jamnagar
Jamshedpur
Jamtara
Jamui
Jangaon
Janjgir-Champa
Jashpur
Jaunpur
Jayashankar Bhupalpally
Jehanabad
Jhabua
Jhajjar
Jhalawar
Jhalod
Jhansi
Jhargram
Jharsuguda
Jhunjhunu
Jind
Jiribam
Jodhpur
Jodhpur Rural
Jogulamba Gadwal
Jorhat
Junagadh
Kabirdham
Kadi
Kaimur
Kaithal
Kakching
Kakinada
Kalaburagi
Kalahandi
Kalimpong
Kallakurichi
Kalol
Kalyan-Dombivli
Kamareddy
Kamjong
Kamle
Kamrup
Kamrup Metropolitan
Kanchipuram
Kandhamal
Kangpokpi
Kangra
Kanker
Kannauj
Kannur
Kanpur
Kanpur Dehat
Kanpur Nagar
Kanyakumari
Kapurthala
Karaikal
Karauli
Karbi Anglong
Kargil
Karimganj
Karimnagar
Karnal
Karur
Kasaragod
Kasganj
Kathua
Katihar
Katni
Kaushambi
Kekri
Kendrapara
Kendujhar
Keyi Panyor
Khagaria
Khairagarh-Chhuikhadan-Gandai
Khairthal
Khairthal-Tijara
Khammam
Khandela
Khandwa
Kharagpur
Khargone
Khawzawl
Kheda
Khordha
Khowai
Khunti
Kinnaur
Kiphire
Kishanganj
Kishtwar
Kochi
Kodagu
Koderma
Kohima
Kokrajhar
Kolar
Kolasib
Kolhapur
Kolkata
Kollam
Kondagaon
Koppal
Koraput
Korba
Koriya
Kot Putli
Kota
Kotputli-Behror
Kottayam
Kozhikode
Kra Daadi
Krishna
Krishnagiri
Kukshi
Kulgam
Kullu
Kumbhalgarh
Kumher
Kumuram Bheem Asifabad
Kupwara
Kurnool
Kurukshetra
Kurung Kumey
Kushinagar
Kutch
Lachhmangarh
Ladnun
Lahaul and Spiti
Lakhimpur
Lakhimpur Kheri
Lakhisarai
Lakhpat
Lakshadweep
Lalitpur
Latehar
Latur
Lawngtlai
Leh
Lepa Rada
Limkheda
Lohardaga
Lohit
Longding
Longleng
Lower Dibang Valley
Lower Siang
Lower Subansiri
Lucknow
Ludhiana
Lunglei
Madhepura
Madhubani
Madurai
Mahabubabad
Mahabubnagar
Maharajganj
Mahasamund
Mahe
Mahendragarh
Mahisagar
Mahoba
Maihar
Mainpuri
Majuli
Makrana
Malappuram
Malda
Malerkotla
Malkangiri
Mamit
Manawar
Mancherial
Mandi
Mandla
Mandsaur
Mandvi
Mandya
Manendragarh-Chirmiri-Bharatpur
Mangaluru
Mangan
Mansa
Mathura
Mau
Mauganj
Mayiladuthurai
Mayurbhanj
Medak
Medchal-Malkajgiri
Meerut
Mehsana
Mira-Bhayandar
Miraj
Mirzapur
Modasa
Moga
Mohla-Manpur-Ambagarh Chowki
Mokokchung
Mon
Moradabad
Morbi
Morena
Morigaon
Morva Hadaf
Mount Abu
Mulugu
Mumbai
Mumbai City
Mumbai Suburban
Mundra
Mungeli
Munger
Murshidabad
Muzaffarnagar
Muzaffarpur
Mysuru
Nabarangpur
Nadia
Nagaon
Nagapattinam
Nagarkurnool
Nagaur
Nagercoil
Nagpur
Nainital
Nakhatrana
Nalanda
Nalbari
Nalgonda
Namakkal
Namchi
Namsai
Nanded
Nandurbar
Nandyal
Narayanpet
Narayanpur
Narmada
Narmadapuram
Narsinghpur
Nashik
Nasirabad
Nathdwara
Navsari
Nawada
Nayagarh
Neem ka Thana
Neemuch
New Delhi
Nicobar
Nilgiris
Nirmal
Niuland
Niwari
Nizamabad
Nohar
Noida
Noklak
Noney
North 24 Parganas
North and Middle Andaman
North Delhi
North East Delhi
North Garo Hills
North Goa
North Tripura
North West Delhi
NTR
Nuapada
Nuh
Osmanabad
Padampur
Pakke-Kessang
Pakur
Pakyong
Palakkad
Palamu
Palanpur
Palghar
Pali
Palnadu
Palwal
Panchkula
Panchmahal
Pandhurna
Panipat
Panna
Panvel
Papum Pare
Parbhani
Parvathipuram Manyam
Paschim Bardhaman
Paschim Medinipur
Patan
Pathanamthitta
Pathankot
Patiala
Patna
Pauri Garhwal
Peddapalli
Perambalur
Peren
Phalodi
Phek
Pherzawl
Pilibhit
Pithoragarh
Poonch
Porbandar
Prakasam
Pratapgarh
Prayagraj
Puducherry
Pudukkottai
Pulwama
Pune
Purba Bardhaman
Purba Medinipur
Puri
Purnia
Purulia
Pusad
Pushkar
Radhanpur
Raebareli
Raichur
Raigad
Raigarh
Raipur
Raisen
Rajakhera
Rajanna Sircilla
Rajgarh
Rajkot
Rajnandgaon
Rajouri
Rajsamand
Ramanagara
Ramanathapuram
Ramban
Ramgarh
Rampur
Ranchi
Rangareddy
Ranipet
Rapar
Ratangarh
Ratlam
Ratnagiri
Rawatsar
Rayagada
Reasi
Rewa
Rewari
Ri Bhoi
Rohtak
Rohtas
Roorkee
Rudraprayag
Rupnagar
Sabarkantha
Sagar
Saharanpur
Saharsa
Sahibganj
Sahibzada Ajit Singh Nagar
Saiha
Saitual
Sakti
Salem
Salumbar
Samastipur
Samba
Sambalpur
Sambhal
Sanchore
Sangareddy
Sangli
Sangrur
Sant Kabir Nagar
Santrampur
Saran
Sarangarh-Bilaigarh
Sardarpur
Sardarshahar
Satara
Satna
Sawai Madhopur
Sehore
Senapati
Seoni
Sepahijala
Seraikela Kharsawan
Serchhip
Shahada
Shahdara
Shahdol
Shaheed Bhagat Singh Nagar
Shahjahanpur
Shahpura
Shajapur
Shamator
Shamli
Sheikhpura
Sheohar
Sheopur
Shi Yomi
Shimla
Shivamogga
Shivpuri
Shopian
Shravasti
Siang
Siddharthnagar
Siddipet
Sidhi
Sidhpur
Sikar
Simdega
Sindhudurg
Singrauli
Sirmaur
Sirohi
Sirsa
Sitamarhi
Sitapur
Sivaganga
Sivasagar
Siwan
Solan
Solapur
Sonbhadra
Sonipat
Sonitpur
Soreng
South 24 Parganas
South Andaman
South Delhi
South East Delhi
South Garo Hills
South Goa
South Salmara-Mankachar
South Tripura
South West Delhi
South West Garo Hills
South West Khasi Hills
Sri Ganganagar
Sri Muktsar Sahib
Sri Potti Sriramulu Nellore
Sri Sathya Sai
Srikakulam
Srinagar
Subarnapur
Sultanpur
Sundargarh
Supaul
Surajpur
Surat
Suratgarh
Surendranagar
Surguja
Suryapet
Tamenglong
Tamulpur
Tapi
Taranagar
Tarn Taran
Tawang
Tehri Garhwal
Tengnoupal
Tenkasi
Thane
Thanjavur
Theni
Thiruvananthapuram
Thoothukudi
Thoubal
Thrissur
Tikamgarh
Tinsukia
Tirap
Tiruchirappalli
Tirunelveli
Tirupathur
Tirupati
Tiruppur
Tiruvallur
Tiruvannamalai
Tiruvarur
Tonk
Tseminyü
Tuensang
Tumakuru
Udaipur
Udalguri
Udgir
Udham Singh Nagar
Udhampur
Udupi
Ujjain
Ukhrul
Ulhasnagar
Umaria
Una
Unakoti
Unjha
Unnao
Upper Siang
Upper Subansiri
Uttar Dinajpur
Uttara Kannada
Uttarkashi
Vadodara
Vaishali
Valsad
Varanasi
Vasai-Virar
Vellore
Vidisha
Vijapur
Vijayanagara
Vijayapura
Vijayawada
Vikarabad
Viluppuram
Virudhunagar
Visakhapatnam
Visnagar
Vizianagaram
Vyara
Wanaparthy
Wankaner
Warangal
Wardha
Washim
Wayanad
West Champaran
West Delhi
West Garo Hills
West Godavari
West Jaintia Hills
West Kameng
West Karbi Anglong
West Khasi Hills
West Siang
West Singhbhum
West Tripura
Wokha
Yadadri Bhuvanagiri
Yadgir
Yamunanagar
Yanam
Yavatmal
YSR Kadapa
Zalod
Zünheboto
`;

export const MR_HQ_NAMES = RAW.split('\n');
